import { digestDeflated, type Digester } from './digest';

export interface ExpectedFile {
  bytes: number;
  sha256: string;
}

const END = 22;

/**
 * Reads finished ZIP files back and compares them with what they should hold.
 *
 * Written separately from the ZIP writer and based only on the archive's own
 * directory, so a mistake in the writer cannot hide itself. Every byte of every
 * entry is hashed again. Throws when anything is missing, extra or different.
 */
export async function verifyArchives(
  archives: readonly Blob[],
  expected: ReadonlyMap<string, ExpectedFile>,
  maxBytes: number,
  digester: Digester,
): Promise<void> {
  const seen = new Set<string>();
  for (const archive of archives) {
    if (archive.size > maxBytes) throw new Error('archive is larger than allowed');
    for (const entry of await directory(archive)) {
      const want = expected.get(entry.path);
      if (!want || seen.has(entry.path)) throw new Error('unexpected archive entry');
      seen.add(entry.path);

      const header = await view(archive, entry.offset, entry.offset + 30);
      if (header.getUint32(0, true) !== 0x04034b50) throw new Error('damaged archive entry');
      const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
      const data = archive.slice(start, start + entry.stored);
      const found =
        entry.method === 8
          ? await digestDeflated(data)
          : { ...(await digester.blob(data)), size: data.size };
      if (
        found.size !== want.bytes ||
        found.size !== entry.size ||
        found.sha256 !== want.sha256 ||
        found.crc32 !== entry.crc32
      ) {
        throw new Error('archive entry does not match its source');
      }
    }
  }
  if (seen.size !== expected.size) throw new Error('archive entry is missing');
}

async function directory(archive: Blob) {
  const end = await view(archive, archive.size - END, archive.size);
  if (end.getUint32(0, true) !== 0x06054b50) throw new Error('damaged archive');
  const count = end.getUint16(10, true);
  const start = end.getUint32(16, true);
  const size = end.getUint32(12, true);
  if (start + size + END !== archive.size) throw new Error('damaged archive directory');
  const raw = await view(archive, start, start + size);
  const entries = [];
  let at = 0;
  while (at < size) {
    if (raw.getUint32(at, true) !== 0x02014b50) throw new Error('damaged archive directory');
    const name = raw.getUint16(at + 28, true);
    entries.push({
      method: raw.getUint16(at + 10, true),
      crc32: raw.getUint32(at + 16, true),
      stored: raw.getUint32(at + 20, true),
      size: raw.getUint32(at + 24, true),
      offset: raw.getUint32(at + 42, true),
      path: new TextDecoder().decode(new Uint8Array(raw.buffer, at + 46, name)),
    });
    at += 46 + name + raw.getUint16(at + 30, true) + raw.getUint16(at + 32, true);
  }
  if (entries.length !== count) throw new Error('damaged archive directory');
  return entries;
}

const view = async (blob: Blob, from: number, to: number) =>
  new DataView(await blob.slice(from, to).arrayBuffer());
