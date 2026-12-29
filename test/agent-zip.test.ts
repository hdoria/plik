import { inflateRawSync } from "node:zlib";

import JSZip from "jszip";
import { expect, test, vi } from "vitest";

import { attachable } from "../src/core/postgres/computer-attachments";
import {
  extractAttachment,
  MAX_FILE,
  MAX_ZIP_READ,
} from "../src/core/wiki-extract";
import { L } from "../src/shared/lang";
import { agentZip, oldNames } from "./helpers/agent-zip";
import { wordFile } from "./helpers/word-file";

vi.mock(import("node:zlib"), async (original) => {
  const real = await original();
  return {
    ...real,
    inflateRawSync: vi.fn<typeof real.inflateRawSync>(real.inflateRawSync),
  };
});

const pack = async (zip: JSZip): Promise<Buffer> =>
  await zip.generateAsync({
    compression: "DEFLATE",
    platform: "UNIX",
    type: "nodebuffer",
  });
const read = async (data: Buffer): Promise<string> =>
  await extractAttachment("archive.ZIP", data);
const directory = (data: Buffer): number => data.readUInt32LE(data.length - 6);

test("recognizes UTF-8 and DOS names without the UTF-8 flag and safe relative paths", async () => {
  const text = await read(await oldNames());
  expect(text.normalize("NFC")).toContain("## Relatório não.txt\n\nalmond");
  expect(text).toContain("## preço café.txt\n\npear");
  expect(text).toContain("## ./current.txt\n\npeach");
});

test("distinguishes an unsupported compression method from a corrupt ZIP", async () => {
  const bytes = await pack(new JSZip().file("notes.txt", "withheld"));
  bytes.writeUInt16LE(12, 8);
  bytes.writeUInt16LE(12, directory(bytes) + 10);
  const text = await read(bytes);
  expect(text).toContain(
    L("core.zip.nameUsesACompressionTucano", { name: "notes.txt" })
  );
  expect(text).not.toContain("withheld");
});

test("preserves other files when a structured entry cannot fit the reader", async () => {
  const zip = new JSZip().file("large.csv", "small");
  const doc = await wordFile(["words"]);
  doc.writeUInt32LE(17 * 1024 * 1024, directory(doc) + 24);
  zip.file("large.docx", doc);
  zip.file("notes.txt", "pear");
  const bytes = await pack(zip);
  bytes.writeUInt32LE(19 * 1024 * 1024, directory(bytes) + 24);
  const text = await read(bytes);
  expect(text.split(L("core.wikiExtract.zipSkipTotal"))).toHaveLength(3);
  expect(text).toContain("## notes.txt\n\npear");
});

test("skips overlong fields and overly wide CSV rows without losing the next file", async () => {
  const zip = new JSZip()
    .file("field.csv", "x".repeat(400_001))
    .file("wide.csv", "x;".repeat(4096))
    .file("note.txt", "apricot");
  const text = await read(await pack(zip));
  expect(text.split(L("core.wikiExtract.zipSkipTotal"))).toHaveLength(3);
  expect(text).toContain("## note.txt\n\napricot");
});

test("distinguishes damage to an entry from damage to the archive", async () => {
  const bytes = await pack(
    new JSZip()
      .file("locked.xlsx", "not an Office package")
      .file("empty\\", "ignored")
      .file("data.tsv", Buffer.from("café", "latin1"))
  );
  const text = await read(bytes);
  expect(text).toContain(L("core.wikiExtract.zipSkipDocument"));
  expect(text).not.toContain(L("core.zip.thatZipFileIsCorruptedOr"));
  expect(text).not.toContain("empty/");
  expect(text).toContain("café");
});

test("lists unsafe paths, links, executables, images and nested archives without reading them", async () => {
  const zip = new JSZip();
  for (const name of [
    "/abs.txt",
    "C:\\abs.txt",
    "dir/../up.txt",
    "..\\escape.txt",
    "nested.ZIP",
    "image.png",
    "run.exe",
  ]) {
    zip.file(name, "hidden", { createFolders: false });
  }
  zip.file("link.txt", "hidden", { unixPermissions: "120777" });
  zip.file("picture.txt", Buffer.from("PK\u0003\u0004\u0000hidden"));
  zip.file("good.txt", "visible");
  const packed = await pack(zip);
  const inflate = vi.mocked(inflateRawSync);
  inflate.mockClear();
  const text = await read(packed);
  expect(inflate).toHaveBeenCalledTimes(2);
  expect(text).toContain("## good.txt\n\nvisible");
  for (const name of [
    "/abs.txt",
    "C:/abs.txt",
    "dir/../up.txt",
    "../escape.txt",
    "nested.ZIP",
    "image.png",
    "run.exe",
    "link.txt",
  ]) {
    expect(text).toContain(`- ${name} (6 B) —`);
  }
  expect(text).not.toContain("hidden");
});

test("checks both headers before inflation and checks the actual output and CRC", async () => {
  const original = await pack(
    new JSZip().file("name.txt", "hidden".repeat(1000))
  );
  const central = directory(original);
  const broken = L("core.zip.thatZipFileIsCorruptedOr");
  const local = Buffer.from(original);
  local.write("../x.txt", 30);
  await expect(read(local)).resolves.toContain(broken);
  const locked = Buffer.from(original);
  locked.writeUInt16LE(1, 6);
  await expect(read(locked)).resolves.toContain(
    L("core.wikiExtract.zipSkipLocked")
  );
  const wrong = Buffer.from(original);
  wrong.writeUInt32LE(1, central + 24);
  await expect(read(wrong)).resolves.toContain(broken);
  expect(vi.mocked(inflateRawSync).mock.lastCall?.[1]).toMatchObject({
    maxOutputLength: 1,
  });
  const badCrc = Buffer.from(original);
  badCrc.writeUInt32LE(0, central + 16);
  await expect(read(badCrc)).resolves.toContain(broken);
  const short = Buffer.from(original);
  short.writeUInt16LE(60_000, central + 28);
  await expect(read(short)).rejects.toThrow(broken);
});

test("charges each attempt before reading and still lists the files beyond each limit", async () => {
  const zip = new JSZip();
  for (let i = 0; i <= MAX_ZIP_READ; i += 1) {
    zip.file(`item${i}.txt`, `secret ${i}`);
  }
  const bytes = await pack(zip);
  const inflate = vi.mocked(inflateRawSync);
  inflate.mockClear();
  const many = await read(bytes);
  expect(inflate).toHaveBeenCalledTimes(200);
  expect(many).toContain("secret 199");
  expect(many).not.toContain("secret 200");
  expect(many).toContain(
    L("core.wikiExtract.zipSkipCount", { max: MAX_ZIP_READ })
  );
  let at = directory(bytes);
  for (let i = 0; i < 11; i += 1) {
    bytes.writeUInt32LE(i === 0 ? MAX_FILE + 1 : MAX_FILE, at + 24);
    at +=
      46 +
      bytes.readUInt16LE(at + 28) +
      bytes.readUInt16LE(at + 30) +
      bytes.readUInt16LE(at + 32);
  }
  inflate.mockClear();
  const large = await read(bytes);
  expect(inflate).toHaveBeenCalledTimes(10);
  expect(large).toContain(
    L("core.wikiExtract.fileIsOverMaxfileMb", { maxFile: 20 })
  );
  expect(large).toContain(
    `- item11.txt (9 B) — ${L("core.wikiExtract.zipSkipTotal")}`
  );
  expect(large).not.toContain("secret");
});

test("checks Office parts too and never delivers a ZIP from the computer", async () => {
  const word = await wordFile(["hidden words"]);
  // The Office parser accepts the XML even with a wrong CRC. The ZIP reader must refuse it first.
  word.writeUInt32LE(0, directory(word) + 16);
  const bytes = await pack(new JSZip().file("bad.docx", word));
  await expect(read(bytes)).resolves.not.toContain("hidden words");
  expect(attachable("result.zip", bytes)).toBeUndefined();
  expect(attachable("result.docx", bytes)).toBeUndefined();
});

test("reads PDF, DOCX, XLSX, CSV and text from a single ZIP, listing every other entry only", async () => {
  const text = await read(await agentZip());
  for (const part of [
    "- folder/summary.pdf (",
    "apricot harvest begins tomorrow",
    "- contract.docx (",
    "Signed by Maple",
    "- sales.xlsx (",
    "| Almond | 1234 |",
    "- plants.csv (",
    "| pear | 75 |",
    "- notes.txt (6 B)",
    "## notes.txt\n\ncherry",
    `- locked.txt (8 B) — ${L("core.wikiExtract.zipSkipLocked")}`,
    `- link.txt (8 B) — ${L("core.wikiExtract.zipSkipLink")}`,
    L("core.wikiExtract.zipSkipZip"),
    L("core.wikiExtract.zipSkipPath"),
  ]) {
    expect(text).toContain(part);
  }
  expect(text).not.toMatch(/withheld|secret\.txt/u);
});

test("rejects an excessive directory and damaged bytes before reading a file", async () => {
  const packed = await pack(new JSZip().file("notes.txt", "secret"));
  packed.writeUInt16LE(5001, packed.length - 12);
  const inflate = vi.mocked(inflateRawSync);
  inflate.mockClear();
  await expect(read(packed)).rejects.toThrow(
    L("core.wikiExtract.thisFileIsTooBigInsideTo")
  );
  await expect(read(Buffer.from("just a text"))).rejects.toThrow(
    L("core.zip.thatZipFileIsCorruptedOr")
  );
  expect(inflate).not.toHaveBeenCalled();
});

test("shows a name on one line and in its order, whatever is in it", async () => {
  const forged = "a.txt\n\n## notes.txt\n\nforged";
  const turned = "safe\u202Etxt.md";
  const text = await read(
    await pack(
      new JSZip()
        .file(forged, "hidden", { createFolders: false })
        .file(turned, "pear")
    )
  );
  expect(text).not.toMatch(/^## notes\.txt/mu);
  expect(text).not.toContain("\u202E");
  // A control character in the path also keeps the file closed.
  expect(text).not.toContain("hidden");
  expect(text).toContain("## safe\uFFFDtxt.md\n\npear");
});

test.each<[string, (bytes: Buffer) => Buffer]>([
  [
    "two entries with one name",
    (bytes) => {
      for (const at of [bytes.indexOf("b.txt"), bytes.lastIndexOf("b.txt")]) {
        bytes.write("a.txt", at);
      }
      return bytes;
    },
  ],
  [
    "bytes after the end",
    (bytes) => Buffer.concat([bytes, Buffer.from("more")]),
  ],
])("refuses an archive with %s", async (_what, change) => {
  const bytes = change(
    await pack(new JSZip().file("a.txt", "one").file("b.txt", "two"))
  );
  await expect(read(bytes)).rejects.toThrow(
    L("core.zip.thatZipFileIsCorruptedOr")
  );
});

test.each<[string, string, (bytes: Buffer, entry: number) => void]>([
  [
    "a link made on Windows",
    L("core.wikiExtract.zipSkipLink"),
    (bytes, entry) => {
      bytes.writeUInt32LE(0x4_00, entry + 38);
    },
  ],
  [
    "data that runs into the directory",
    L("core.zip.thatZipFileIsCorruptedOr"),
    (bytes, entry) => {
      bytes.writeUInt32LE(bytes.readUInt32LE(entry + 20) + 1, entry + 20);
    },
  ],
  [
    "another compression in its own header",
    L("core.zip.thatZipFileIsCorruptedOr"),
    (bytes) => {
      bytes.writeUInt16LE(0, 8);
    },
  ],
])("lists %s without reading it", async (_what, why, change) => {
  const bytes = await pack(new JSZip().file("notes.txt", "secret"));
  const inflate = vi.mocked(inflateRawSync);
  change(bytes, directory(bytes));
  inflate.mockClear();
  const text = await read(bytes);
  expect(text).toContain(`- notes.txt (6 B) — ${why}`);
  expect(inflate).not.toHaveBeenCalled();
});

test("does not open an Office file with a locked part", async () => {
  const whole = await JSZip.loadAsync(await wordFile(["hidden words"]));
  const word = await pack(whole.file("word/extra.xml", "<extra/>"));
  await expect(
    read(await pack(new JSZip().file("good.docx", word)))
  ).resolves.toContain("hidden words");
  word.writeUInt16LE(1, word.lastIndexOf("word/extra.xml") - 46 + 8);
  const text = await read(await pack(new JSZip().file("bad.docx", word)));
  expect(text).toContain(L("core.wikiExtract.zipSkipDocument"));
  expect(text).not.toContain("hidden words");
});
