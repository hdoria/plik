// A text in the letters of Windows, attached to a message on PostgreSQL
// (src/core/postgres/attachments.ts): how it is kept, read, served and
// recognized when it is sent again. No database: what is written with a message
// and read back is in postgres-message-attachments.test.ts.
import { once } from "node:events";
import { createServer } from "node:http";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  attachedText,
  kept,
  readAttachments,
  servedAs,
} from "../src/core/postgres/attachments";
import type { NewAttachment } from "../src/core/postgres/attachments";
import { attachable } from "../src/core/postgres/computer-attachments";
import { contentHash } from "../src/core/postgres/message-receipts";
import { serveAttachment } from "../src/server/postgres-attachments";
import { windowsFile } from "./helpers/windows-file";

const UTF8 = "text/plain; charset=utf-8";
const WINDOWS = "text/plain; charset=windows-1254";
const OCTETS = "application/octet-stream";
// As Excel saves a CSV in Portuguese.
const SHEET =
  "Cliente;Preço;Observação\r\nSão João;R$ 1.234,56;à vista\r\n“AÇAÍ DO CAFÉ”;9 €;até março…\r\n";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10]);

describe("an attached text in the letters of Windows", () => {
  it.each([
    ["planilha.csv", "csv"],
    ["bloco de notas.txt", "text"],
    ["nota.md", "text"],
    ["dados.TSV", "text"],
    ["registro.log", "text"],
  ])("opens with its accents, %s", (name, kind) => {
    const data = windowsFile(SHEET);
    const [file] = readAttachments(
      [],
      [{ data: data.toString("base64"), name }]
    );
    expect(file).toMatchObject({ kind, mime: WINDOWS, name });
    expect(file?.data).toStrictEqual(data);
    expect(file && attachedText(file)).toBe(SHEET);
    expect(file && servedAs(file, false)).toStrictEqual({
      inline: true,
      type: WINDOWS,
    });
    expect(file && servedAs(file, true)).toStrictEqual({
      inline: false,
      type: OCTETS,
    });
  });

  const text = windowsFile("São João;1");

  it.each([
    ["a zero byte", "a.csv", Buffer.concat([text, Buffer.from([0])])],
    ["a control character", "a.csv", Buffer.concat([text, Buffer.from([27])])],
    ["no letter", "a.txt", Buffer.concat([text, Buffer.from([0x81])])],
    ["the letters of DOS", "a.csv", Buffer.from("pre\u0087o;1", "latin1")],
    ["another alphabet", "a.txt", Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5])],
    ["a program", "a.csv", Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03])],
    [
      "UTF-8 with a broken letter",
      "a.txt",
      Buffer.concat([Buffer.from("São João"), Buffer.from([0xe3])]),
    ],
    ["a page", "a.html", windowsFile("<p>São João</p>")],
    ["a drawing", "a.svg", windowsFile("<svg><title>São</title></svg>")],
    ["no ending", "planilha", text],
  ])("is only that: with %s it is a mere file", (_what, name, data) => {
    const file = kept(name, data);
    expect(file).toMatchObject({ data, kind: "file", mime: OCTETS });
    expect(attachedText(file)).toBeNull();
    expect(servedAs(file, false)).toStrictEqual({
      inline: false,
      type: OCTETS,
    });
  });

  it("is a picture when its bytes are, whatever its name", () => {
    expect(kept("a.csv", PNG)).toMatchObject({ kind: "image", name: "a.png" });
  });

  it.each([
    ["as it is", "São João; “AÇAÍ”"],
    ["with the mark at its start", "\uFEFFSão João; à vista"],
    ["with a sign that says a letter was lost", "S\uFFFDo Jo\uFFFDo"],
  ])("leaves UTF-8 as it was, %s", (_what, said) => {
    const file = kept("a.csv", Buffer.from(said));
    expect(file).toMatchObject({ kind: "csv", mime: UTF8 });
    expect(attachedText(file)).toBe(said);
    expect(servedAs(file, false)).toStrictEqual({ inline: true, type: UTF8 });
  });

  it("leaves what was attached before it was read a mere file", () => {
    const before = { data: text, kind: "file", mime: OCTETS } as const;
    expect(attachedText(before)).toBeNull();
    expect(servedAs(before, false)).toStrictEqual({
      inline: false,
      type: OCTETS,
    });
  });

  it("is never served as anything but plain text, whatever is kept with it", () => {
    for (const mime of ["text/html", `${WINDOWS}, text/html`, "", OCTETS]) {
      for (const kind of ["csv", "text"] as const) {
        expect(servedAs({ kind, mime }, false)).toStrictEqual({
          inline: true,
          type: UTF8,
        });
      }
    }
  });

  it("goes with an agent's answer from its computer", () => {
    expect(attachable("vendas.csv", windowsFile(SHEET))).toMatchObject({
      kind: "csv",
      mime: WINDOWS,
    });
  });

  it("is the same message when it is sent again after an update", () => {
    const now = kept("planilha.csv", windowsFile(SHEET));
    // As a server that didn't read it kept it, and wrote its receipt.
    const before: NewAttachment = { ...now, kind: "file", mime: OCTETS };
    const hash = contentHash({ attachments: [now], text: "Segue" });
    expect(hash).toBe(contentHash({ attachments: [before], text: "Segue" }));
    for (const other of [
      kept("outra.csv", now.data),
      kept(now.name, windowsFile(`${SHEET}à`)),
      kept(now.name, Buffer.from(SHEET)),
    ]) {
      expect(contentHash({ attachments: [other], text: "Segue" })).not.toBe(
        hash
      );
    }
  });
});

describe("its address", () => {
  const said = `<script>alert(1)</script>;${SHEET}`;
  const file = kept("planilha.csv", windowsFile(said));
  const { data, ...details } = { ...file, size: file.data.length };
  const server = createServer((req, res) => {
    serveAttachment(
      {
        attachmentDetails: async () => await Promise.resolve(details),
        attachmentFile: async () => await Promise.resolve({ ...details, data }),
      },
      req,
      res,
      new URL(req.url ?? "/", "http://tucano.example"),
      { about: "", id: "person-ana", name: "Ana", role: "member" },
      () => true,
      vi.fn<(error: unknown) => void>()
    );
  });
  const ask = async (query = "", method = "GET"): Promise<Response> => {
    const at = server.address();
    const port = typeof at === "object" ? at?.port : undefined;
    const address = `http://127.0.0.1:${port}/artifact/${file.id}/planilha.csv`;
    return await fetch(`${address}${query}`, { method });
  };

  beforeAll(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  });

  afterAll(() => {
    server.close();
  });

  it("gives the bytes that were sent, as plain text in those letters", async () => {
    const shown = await ask();
    const bytes = await shown.arrayBuffer();
    expect(Buffer.from(bytes)).toStrictEqual(data);
    expect(Object.fromEntries(shown.headers)).toMatchObject({
      "content-type": WINDOWS,
      "x-content-type-options": "nosniff",
    });
    expect(shown.headers.get("content-disposition")).toMatch(/^inline;/u);
    expect(shown.headers.get("content-security-policy")).toMatch(
      /^sandbox; default-src 'none'/u
    );
    // What a browser does with them.
    const letters = shown.headers.get("content-type")?.split("charset=")[1];
    expect(new TextDecoder(letters).decode(bytes)).toBe(said);
  });

  it("says the same to who asks only what it is", async () => {
    const [shown, asked] = [await ask(), await ask("", "HEAD")];
    for (const name of ["content-type", "content-length"]) {
      expect([name, asked.headers.get(name)]).toStrictEqual([
        name,
        shown.headers.get(name),
      ]);
    }
  });

  it("downloads the same bytes, only to be saved", async () => {
    const saved = await ask("?download=1");
    expect(Buffer.from(await saved.arrayBuffer())).toStrictEqual(data);
    expect(saved.headers.get("content-type")).toBe(OCTETS);
    expect(saved.headers.get("content-disposition")).toMatch(/^attachment;/u);
  });
});
