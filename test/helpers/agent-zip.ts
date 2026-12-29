import ExcelJS from "exceljs";
import JSZip from "jszip";

import { blocksOf } from "../../src/core/made-files/blocks";
import { pdfOf } from "../../src/core/made-files/pdf";
import { wordFile } from "./word-file";

// Relationships, not a particular file name, select the main Word part.
async function renamedWord(): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await wordFile(["Signed by Maple"]));
  const old = "word/document.xml";
  const body = await zip.file(old)?.async("string");
  if (body === undefined) {
    throw new Error("Missing Word part");
  }
  zip.remove(old);
  zip.file("word/document2.xml", body);
  await Promise.all(
    ["[Content_Types].xml", "_rels/.rels"].map(async (name) => {
      const text = await zip.file(name)?.async("string");
      zip.file(name, text?.replace(old, "word/document2.xml") ?? "");
    })
  );
  return await zip.generateAsync({ type: "nodebuffer" });
}

export async function oldNames(): Promise<Buffer> {
  // Both the local header and the directory have the name without the UTF-8 flag.
  const dos = Buffer.from("pre\u0087o caf\u0082.txt", "latin1");
  const utf = Buffer.from("Relatório não.txt".normalize("NFD"));
  const zip = new JSZip();
  zip.file("x".repeat(dos.length), "pear");
  zip.file("y".repeat(utf.length), "almond");
  zip.file("./current.txt", "peach", { createFolders: false });
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  for (const [name, fill] of [
    [dos, "x"],
    [utf, "y"],
  ] as const) {
    const pattern = fill.repeat(name.length);
    name.copy(bytes, bytes.indexOf(pattern));
    name.copy(bytes, bytes.lastIndexOf(pattern));
  }
  return bytes;
}

// All fictional data. Neither the MIME type nor the outer name says what is in here.
export async function agentZip(): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Sales");
  sheet.addRows([
    ["Store", "Total"],
    ["Almond", 1234],
  ]);
  sheet.getCell("B2").note = "Check totals";
  const pdf = pdfOf(blocksOf("The apricot harvest begins tomorrow").blocks, {
    lang: "en",
    title: "Report",
  });
  if (!pdf) {
    throw new Error("Missing sample PDF");
  }
  const zip = new JSZip();
  zip.file("folder/summary.pdf", pdf);
  zip.file("contract.docx", await renamedWord());
  zip.file("sales.xlsx", await book.xlsx.writeBuffer());
  zip.file("plants.csv", "fruit;price\npear;75");
  zip.file("notes.txt", "cherry");
  zip.file("locked.txt", "withheld");
  zip.file(
    "other.zip",
    await new JSZip()
      .file("secret.txt", "withheld")
      .generateAsync({ type: "nodebuffer" })
  );
  zip.file("link.txt", "withheld", { unixPermissions: "120777" });
  zip.file("../outside.txt", "withheld", { createFolders: false });
  zip.file("photo.png", "withheld");
  zip.file("program.exe", "withheld");
  const bytes = await zip.generateAsync({
    compression: "DEFLATE",
    platform: "UNIX",
    type: "nodebuffer",
  });
  const name = bytes.lastIndexOf("locked.txt");
  bytes.writeUInt16LE(1, name - 46 + 8);
  return bytes;
}
