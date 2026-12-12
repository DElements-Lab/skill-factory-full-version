import { crc32 } from "node:zlib";
import { sha256 } from "../skillfile.mjs";
import { zipEntries } from "../zip.mjs";

import { assertPersonalSkillInput, validatePersonalSkill } from "./validate-skill.mjs";

const MAX_BYTES = 256 * 1024;

// DOS 1980-01-01 at 00:00 is constant across time zones.
function storedEntry({ name, data }, offset) {
  const filename = Buffer.from(name, "utf8");
  const checksum = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // minimum reader version
  local.writeUInt16LE(0x0800, 6); // UTF-8 filename
  local.writeUInt16LE(0x0021, 12); // DOS date
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4); // created by ZIP 2.0, DOS-compatible attributes
  local.copy(central, 6, 4, 30); // common entry fields through extra-field length
  central.writeUInt32LE(0x20, 38); // ordinary archive file

  central.writeUInt32LE(offset, 42);
  return { local: Buffer.concat([local, filename, data]), central: Buffer.concat([central, filename]) };
}

export function storedArchive(entries) {
  const payloads = [];
  const directory = [];
  let offset = 0;
  for (const entry of entries) {
    const { local, central } = storedEntry(entry, offset);
    payloads.push(local);
    directory.push(central);
    offset += local.length;
  }

  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...payloads, index, end]);
}

/** Bundle the exact bytes of checked Preview packages. Each skill remains individually importable. */
export function packagePersonalSkillSet(results) {
  const names = new Set();
  const entries = results.map(({ archive, receipt }) => {
    const path = receipt.name + "/SKILL.md";
    const parts = zipEntries(archive, { match: /.*/, maxBytes: MAX_BYTES });
    if (parts.length !== 1 || parts[0].name !== path || sha256(archive) !== receipt.archiveSha256
        || sha256(parts[0].data) !== receipt.skillSha256 || names.has(path)) {
      throw new Error("Expected distinct validated skill files");
    }
    names.add(path);
    return parts[0];
  });
  const archive = storedArchive(entries);
  const reopened = zipEntries(archive, { match: /.*/, maxBytes: MAX_BYTES * entries.length });
  if (reopened.length !== entries.length ||
      reopened.some(({ name, data }, i) => entries[i].name !== name || !entries[i].data.equals(data))) {
    throw new Error("Skill set did not match the validated individual files");
  }
  return archive;
}

export function assertPersonalPackageInput({ name, text }) {
  assertPersonalSkillInput(name, text);
}

/** Package only the locally validated bytes. Host behavior is checked separately. */
export async function packagePersonalSkill({ name, text }) {
  const bytes = validatePersonalSkill(name, text);
  const path = `${name}/SKILL.md`;
  const archive = storedArchive([{ name: path, data: bytes }]);
  const entries = zipEntries(archive, { match: /.*/, maxBytes: MAX_BYTES });
  if (entries.length !== 1 || entries[0].name !== path || !entries[0].data.equals(bytes)) {
    throw new Error("Packaged skill did not match the validated file");
  }
  return { archive, skillText: bytes.toString("utf8"), skillSha256: sha256(bytes), archiveSha256: sha256(archive) };
}
