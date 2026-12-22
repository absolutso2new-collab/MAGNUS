import { inflateRawSync } from 'node:zlib';

interface CentralEntry {
  name: string;
  method: number;
  compressed: number;
  size: number;
  offset: number;
}

const MAX_ENTRIES = 5000;

function entries(data: Uint8Array): CentralEntry[] | null {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.length < 22) return null;
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const total = Math.min(buf.readUInt16LE(end + 10), MAX_ENTRIES);
  let pos = buf.readUInt32LE(end + 16);
  const out: CentralEntry[] = [];
  for (let n = 0; n < total; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    if (pos + 46 + nameLen > buf.length) break;
    out.push({
      name: buf.toString('utf8', pos + 46, pos + 46 + nameLen),
      method: buf.readUInt16LE(pos + 10),
      compressed: buf.readUInt32LE(pos + 20),
      size: buf.readUInt32LE(pos + 24),
      offset: buf.readUInt32LE(pos + 42),
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export function zipNames(data: Uint8Array): string[] {
  return (entries(data) ?? []).map((e) => e.name);
}

/** The bytes of one entry. Nothing is written to disk; an entry bigger than `maxBytes` once unpacked is refused (zip bombs). */
export function readZipBytes(data: Uint8Array, name: string, maxBytes: number): Buffer | null {
  const e = entries(data)?.find((x) => x.name === name);
  if (!e || e.size > maxBytes) return null;
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) return null;
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  const body = buf.subarray(start, start + e.compressed);
  if (body.length !== e.compressed) return null;
  try {
    if (e.method === 0) return Buffer.from(body);
    if (e.method === 8) return inflateRawSync(body, { maxOutputLength: maxBytes });
  } catch {
    return null;
  }
  return null;
}

export function readZipEntry(data: Uint8Array, name: string, maxBytes: number): string | null {
  return readZipBytes(data, name, maxBytes)?.toString('utf8') ?? null;
}
