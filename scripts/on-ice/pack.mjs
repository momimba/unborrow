// Deterministic ZIP with five fixed, uncompressed files. No directory walks,
// timestamps from disk, extra fields or input from the original rehearsal ZIP.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import { verifySummary } from "./verify.mjs";

const read = file => readFileSync(new URL(file, import.meta.url));
const digest = data => createHash("sha256").update(data).digest("hex");

export function summaryZip() {
  const files = [
    ["summary.json", read("./summary.json")],
    ["verify.mjs", read("./verify.mjs")],
    ["NOTICE.txt", read("./NOTICE.txt")],
    ["LICENSE", read("../../LICENSE")],
  ];
  verifySummary(JSON.parse(files[0][1].toString("utf8")));
  const sums = files.map(([name, data]) => digest(data) + "  " + name + "\n").join("");
  files.push(["SHA256SUMS", Buffer.from(sums)]);

  const local = [], central = [];
  let offset = 0;
  for (const [file, data] of files) {
    const name = Buffer.from(file, "ascii");
    assert(data.length < 65536 && !data.includes(0), "Expected a small text file: " + file);
    // ZIP32, store method, DOS date 1980-01-01. The central directory uses
    // the same CRC, lengths and name as the corresponding local file header.
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(0x0314, 4);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(0o100644 * 65536, 38);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

if (process.argv[1] === import.meta.filename) process.stdout.write(summaryZip());
