import { deflateSync, inflateSync } from 'fflate';

export interface Digest {
  sha256: string;
  crc32: number;
}

export interface PackedText extends Digest {
  size: number;
  /** Raw deflate stream. */
  data: Uint8Array<ArrayBuffer>;
}

const TABLE = new Uint32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export async function digestBytes(bytes: Uint8Array<ArrayBuffer>): Promise<Digest> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return {
    sha256: [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
    crc32: crc32(bytes),
  };
}

export async function digestBlob(blob: Blob): Promise<Digest> {
  return digestBytes(new Uint8Array(await blob.arrayBuffer()));
}

export async function packText(text: string): Promise<PackedText> {
  const bytes = new TextEncoder().encode(text);
  const digest = await digestBytes(bytes);
  return { ...digest, size: bytes.length, data: new Uint8Array(deflateSync(bytes, { level: 6 })) };
}

/** Reads back what `packText` wrote. */
export async function digestDeflated(blob: Blob): Promise<Digest & { size: number }> {
  const bytes = new Uint8Array(inflateSync(new Uint8Array(await blob.arrayBuffer())));
  return { ...(await digestBytes(bytes)), size: bytes.length };
}

export interface Digester {
  blob(blob: Blob): Promise<Digest>;
  text(text: string): Promise<PackedText>;
}

export const inlineDigester: Digester = { blob: digestBlob, text: packText };
