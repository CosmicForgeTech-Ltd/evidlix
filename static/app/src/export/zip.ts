/** One archive member whose bytes, checksum and sizes are already known. */
export interface ZipEntry {
  path: string;
  data: Blob | Uint8Array<ArrayBuffer>;
  crc32: number;
  /** Size of `data` as stored. */
  storedSize: number;
  /** Original size. */
  size: number;
  method: 'store' | 'deflate';
}

const UTF8 = 0x0800;
const MAX_32 = 0xffffffff;
export const MAX_ENTRIES = 65_000;

/** Size of the record that ends every archive. */
export const END_SIZE = 22;
/** What one entry adds to an archive: its data, two headers and its name twice. */
export const entryOverhead = (entry: ZipEntry): number =>
  entry.storedSize + 30 + 46 + 2 * new TextEncoder().encode(entry.path).length;

/**
 * Writes a ZIP file around existing blobs without copying their contents, so an
 * archive needs almost no memory beyond the files it contains.
 *
 * The output is deterministic for the same entries and date. ZIP64 is not
 * needed because parts are capped far below 4 GB and 65,535 entries.
 */
export function buildZip(entries: readonly ZipEntry[], modified: Date): Blob {
  if (entries.length > MAX_ENTRIES) throw new Error('too many archive entries');
  const chunks: BlobPart[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  const [time, date] = dosTime(modified);
  let offset = 0;

  for (const entry of entries) {
    assertSafePath(entry.path);
    const name = new TextEncoder().encode(entry.path);
    const common = new Uint8Array(26);
    const view = new DataView(common.buffer);
    view.setUint16(0, 20, true);
    view.setUint16(2, UTF8, true);
    view.setUint16(4, entry.method === 'deflate' ? 8 : 0, true);
    view.setUint16(6, time, true);
    view.setUint16(8, date, true);
    view.setUint32(10, entry.crc32, true);
    view.setUint32(14, entry.storedSize, true);
    view.setUint32(18, entry.size, true);
    view.setUint16(22, name.length, true);

    const local = new Uint8Array(30 + name.length);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    local.set(common, 4);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    central.set(common, 6);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);

    chunks.push(local, entry.data);
    directory.push(central);
    offset += local.length + entry.storedSize;
    if (offset > MAX_32) throw new Error('archive part is too large');
  }

  const directorySize = directory.reduce((sum, item) => sum + item.length, 0);
  const end = new Uint8Array(END_SIZE);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);
  return new Blob([...chunks, ...directory, end], { type: 'application/zip' });
}

/** Last line of defence: nothing may be written outside the extraction folder. */
function assertSafePath(path: string): void {
  const segments = path.split('/');
  const bad =
    // eslint-disable-next-line no-control-regex
    /[\\:\u0000-\u001f]/.test(path) || segments.some((s) => !s || s === '.' || s === '..');
  if (bad) throw new Error('unsafe archive path');
}

function dosTime(value: Date): [number, number] {
  const year = Math.min(2107, Math.max(1980, value.getUTCFullYear()));
  return [
    (value.getUTCHours() << 11) | (value.getUTCMinutes() << 5) | (value.getUTCSeconds() >> 1),
    ((year - 1980) << 9) | ((value.getUTCMonth() + 1) << 5) | value.getUTCDate(),
  ];
}
