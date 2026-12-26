// Reads the ZIP that ANAF gives for one message (card a9dc716e): a handful of small files, stored or deflated.
// Strict and small instead of a dependency; whatever is out of the ordinary is refused.
import { inflateRawSync } from "node:zlib";

export class BadZip extends Error { constructor() { super("bad_zip"); this.name = "BadZip"; } }

const MAX_FILES = 10, MAX_SIZE = 40 * 1024 * 1024; // all files together, unpacked
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function unzip(file: Uint8Array): { name: string; data: Uint8Array }[] {
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  try {
    let end = b.length - 22;
    for (const stop = Math.max(0, end - 0xffff); end >= stop && b.readUInt32LE(end) !== 0x06054b50; end--);
    if (end < 0 || b.readUInt32LE(end) !== 0x06054b50) throw new BadZip();
    const count = b.readUInt16LE(end + 10), out: { name: string; data: Uint8Array }[] = [];
    if (count > MAX_FILES) throw new BadZip();
    let room = MAX_SIZE;
    for (let k = 0, at = b.readUInt32LE(end + 16); k < count; k++) {
      if (b.readUInt32LE(at) !== 0x02014b50) throw new BadZip();
      const flags = b.readUInt16LE(at + 8), method = b.readUInt16LE(at + 10), crc = b.readUInt32LE(at + 16);
      const packed = b.readUInt32LE(at + 20), size = b.readUInt32LE(at + 24), nameLength = b.readUInt16LE(at + 28), head = b.readUInt32LE(at + 42);
      const name = b.toString("utf8", at + 46, at + 46 + nameLength);
      at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
      if (name.endsWith("/")) continue;
      if (flags & 1 || (method !== 0 && method !== 8) || size > room || b.readUInt32LE(head) !== 0x04034b50) throw new BadZip();
      const from = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28), raw = b.subarray(from, from + packed);
      const data = method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }) : raw;
      if (raw.length !== packed || data.length !== size || crc32(data) !== crc) throw new BadZip();
      room -= size;
      out.push({ name, data });
    }
    return out;
  } catch { throw new BadZip(); }
}
