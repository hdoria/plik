import ExcelJS from "exceljs";
import JSZip from "jszip";

import { blocksOf } from "../../src/core/made-files/blocks";
import { pdfOf } from "../../src/core/made-files/pdf";
import { wordFile } from "./word-file";

// All fictional data. Neither the MIME type nor the outer name says what is in here.
export async function agentZip(): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Sales").addRows([
    ["Store", "Total"],
    ["Almond", 1234],
  ]);
  const pdf = pdfOf(blocksOf("The apricot harvest begins tomorrow").blocks, {
    lang: "en",
    title: "Report",
  });
  if (!pdf) {
    throw new Error("Missing sample PDF");
  }
  const zip = new JSZip();
  zip.file("folder/summary.pdf", pdf);
  zip.file("contract.docx", await wordFile(["Signed by Maple"]));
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
