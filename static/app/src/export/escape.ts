const HTML: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function html(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML[char]);
}

/** Allows only link targets that cannot run code when a reader clicks them. */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Encodes one CSV cell. Text that a spreadsheet would read as a formula gets a
 * leading apostrophe; genuine numbers are left alone.
 */
export function csvCell(value: string | number): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '""';
  const risky =
    /^[\s\u00a0\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20]/.test(value) || /^[\t\r\n]/.test(value);
  return `"${(risky ? `'${value}` : value).replace(/"/g, '""')}"`;
}

/** UTF-8 with a byte order mark and CRLF, which Excel and LibreOffice both read. */
export function csv(rows: readonly (readonly (string | number)[])[]): string {
  return `\ufeff${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)(\.|$)/i;
// Control characters, characters Windows forbids, and invisible direction marks
// that can disguise a file's real extension.
const UNSAFE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** Turns any file name into a single, portable path segment. */
export function safeSegment(name: string, maxBytes = 120): string {
  let clean = name
    .normalize('NFC')
    .replace(UNSAFE, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (!clean) clean = 'file';
  if (RESERVED.test(clean)) clean = `_${clean}`;
  const size = (text: string) => new TextEncoder().encode(text).length;
  if (size(clean) > maxBytes) {
    const extension = /\.[A-Za-z0-9]{1,15}$/.exec(clean)?.[0] ?? '';
    const stem = [...clean.slice(0, clean.length - extension.length)];
    while (stem.length > 0 && size(stem.join('') + extension) > maxBytes) stem.pop();
    clean = stem.join('').replace(/[\s.]+$/, '') + extension;
  }
  return clean;
}

export function slug(value: string): string {
  const ascii = value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  return ascii || 'handover';
}

/** ISO date and time in UTC, or the original text when it is not a date. */
export function utc(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  // Jira writes offsets as +0000, which not every engine parses.
  const time = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(time)
    ? value
    : `${new Date(time).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}
