// Entries of a zip archive held in memory. The bytes are untrusted (anyone who can edit the Drive folder can replace
// the file), so every offset and length is checked against the buffer before it is read, only stored and deflated
// entries are read, and inflating stops at a byte limit (a small archive can expand to gigabytes). Zip64, encrypted
// and split archives are refused, not half read. CRCs are not checked: Drive's md5 already covers the download.
import { inflateRawSync } from "node:zlib";

const END_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const END_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const ENCRYPTED = 0x1;
const UTF8_NAME = 0x800;

const fail = (what) => {
  throw new Error(`zip: ${what}`);
};
// Entry names are archive text: only plain characters reach an error message.
const shown = (name) => JSON.stringify(name.replace(/[^\w./-]/g, "?").slice(0, 120));

/**
 * @param {Buffer} buf the whole archive
 * @param {{ match: RegExp, maxBytes: number }} o entries whose name matches (no `g` flag); at most maxBytes inflated in all
 * @returns {{ name: string, data: Buffer }[]} in archive order
 */
export function zipEntries(buf, { match, maxBytes }) {
  let end = -1;
  for (let p = buf.length - END_SIZE; p >= 0 && p >= buf.length - END_SIZE - MAX_COMMENT; p--) {
    if (buf.readUInt32LE(p) === END_SIG) {
      end = p;
      break;
    }
  }
  if (end < 0) fail("no end of central directory record (not a zip archive?)");
  const [disk, dirDisk, onDisk, count] = [4, 6, 8, 10].map((o) => buf.readUInt16LE(end + o));
  const dirSize = buf.readUInt32LE(end + 12);
  const dirStart = buf.readUInt32LE(end + 16);
  if (count === 0xffff || dirSize === 0xffffffff || dirStart === 0xffffffff) fail("zip64 archives are not read");
  if (disk !== 0 || dirDisk !== 0 || onDisk !== count) fail("split archives are not read");
  const dirEnd = dirStart + dirSize;
  if (dirEnd > end) fail("central directory runs past its end record");

  const out = [];
  let total = 0;
  for (let i = 0, p = dirStart; i < count; i++) {
    if (p + CENTRAL_SIZE > dirEnd || buf.readUInt32LE(p) !== CENTRAL_SIG) fail(`entry ${i + 1}: bad central directory record`);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const packed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLength = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const next = p + CENTRAL_SIZE + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (next > dirEnd) fail(`entry ${i + 1}: record runs past the central directory`);
    const name = buf.toString(flags & UTF8_NAME ? "utf8" : "latin1", p + CENTRAL_SIZE, p + CENTRAL_SIZE + nameLength);
    p = next;
    if (flags & ENCRYPTED) fail(`${shown(name)}: encrypted entries are not read`);
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) fail(`${shown(name)}: zip64 entries are not read`);
    if (!match.test(name)) continue;
    if (method !== 0 && method !== 8) fail(`${shown(name)}: compression method ${method} is not read`);
    if (local + LOCAL_SIZE > dirStart || buf.readUInt32LE(local) !== LOCAL_SIG) fail(`${shown(name)}: bad local header`);
    // The local header's own name and extra lengths place the data; the sizes come from the central directory.
    const start = local + LOCAL_SIZE + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + packed > dirStart) fail(`${shown(name)}: data runs past the central directory`);
    if (size > maxBytes - total) fail(`more than ${maxBytes} bytes inflated`);
    const raw = buf.subarray(start, start + packed);
    let data = raw;
    if (method === 8) {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, maxBytes - total) });
      } catch (err) {
        fail(err?.code === "ERR_BUFFER_TOO_LARGE" ? `more than ${maxBytes} bytes inflated` : `${shown(name)}: cannot inflate (${err?.code ?? "error"})`);
      }
    }
    if (data.length !== size) fail(`${shown(name)}: ${data.length} bytes, the central directory says ${size}`);
    total += data.length;
    out.push({ name, data });
  }
  return out;
}
