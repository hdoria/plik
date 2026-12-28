// How the files of an agent's desktop become one package and come back
// (docs/adr/0021, "A pasta guardada"), on a real folder. With the desktop's own
// programs it is in runner-desk-docker.test.ts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PACKAGE, packed, unpack } from "../src/runner/desk/package.ts";

const MOST = 10_000_000;
const NAME = "Relatório ção.txt";
const bytesOf = (folder: string, most = MOST): Buffer | undefined => {
  const all = packed(Buffer.from(folder), most);
  const bytes = all && Buffer.concat([...all.parts()]);
  expect(bytes?.length).toBe(all?.size);
  return bytes;
};
// One whose digest is right, whatever it says.
const sealed = (...said: (object | string)[]): Buffer => {
  const inside = Buffer.concat(
    said.map((one) =>
      Buffer.from(typeof one === "string" ? one : `${JSON.stringify(one)}\n`)
    )
  );
  const digest = createHash("sha256").update(inside).digest();
  return Buffer.concat([inside, digest]);
};
const named = (name: string): string => Buffer.from(name).toString("base64");
const end = { end: true };
const file = (name: string, text: string) => [
  { changed: 1000, file: named(name), size: Buffer.byteLength(text) },
  text,
];

// The box is always Linux, and Windows has neither these links nor modes.
describe.skipIf(process.platform === "win32")("a desktop's files", () => {
  let root = "";
  let from = "";
  let to = "";
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "desk-package-"));
    [from, to] = [path.join(root, "from"), path.join(root, "to")];
    mkdirSync(from);
    mkdirSync(to);
  });
  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  // In pieces that end anywhere.
  const comes = async (bytes: Buffer, size = bytes.length): Promise<void> => {
    const parts = Array.from(
      { length: Math.ceil(bytes.length / 777) },
      (_, n) => bytes.subarray(n * 777, (n + 1) * 777)
    );
    await unpack(Readable.from(parts), size, Buffer.from(to));
  };

  it("come back as they were, with their dates", async () => {
    const big = Buffer.alloc(PACKAGE.part * 2 + 5, "popos");
    mkdirSync(path.join(from, "Pasta", "vazia"), { recursive: true });
    writeFileSync(path.join(from, "Pasta", NAME), "ação");
    writeFileSync(path.join(from, "Pasta", "nada"), "");
    writeFileSync(path.join(from, "grande.bin"), big);
    const day = new Date("2026-03-04T05:06:07Z");
    utimesSync(path.join(from, "grande.bin"), day, day);

    await comes(bytesOf(from) ?? Buffer.alloc(0));
    expect(
      readdirSync(to, { recursive: true }).map(String).toSorted()
    ).toStrictEqual(
      readdirSync(from, { recursive: true }).map(String).toSorted()
    );
    expect(readFileSync(path.join(to, "Pasta", NAME), "utf-8")).toBe("ação");
    expect(readFileSync(path.join(to, "grande.bin")).equals(big)).toBeTruthy();
    expect(statSync(path.join(to, "grande.bin")).mtime).toStrictEqual(day);
  });

  it("leave out what a program could have left to be read by itself", () => {
    writeFileSync(path.join(root, "own.txt"), "someone else's");
    mkdirSync(path.join(from, ".fonts"));
    writeFileSync(path.join(from, ".fonts", "bad.ttf"), "x");
    writeFileSync(path.join(from, ".~lock.a.odt#"), "x");
    symlinkSync(root, path.join(from, "away"));
    symlinkSync(path.join(root, "own.txt"), path.join(from, "own.txt"));
    execFileSync("mkfifo", [path.join(from, "pipe")]);
    expect(bytesOf(from)).toStrictEqual(sealed(end));
    // It is still in use, so nothing is taken away.
    expect(readdirSync(from)).toContain(".~lock.a.odt#");
  });

  it("are read also when a program shut them", () => {
    mkdirSync(path.join(from, "shut"));
    writeFileSync(path.join(from, "shut", "note"), "note");
    chmodSync(path.join(from, "shut", "note"), 0o000);
    chmodSync(path.join(from, "shut"), 0o000);
    expect(bytesOf(from)?.toString("latin1")).toContain("}\nnote{");
  });

  it("are one package only up to a size", () => {
    writeFileSync(path.join(from, "a"), "x".repeat(1000));
    const size = bytesOf(from)?.length ?? 0;
    expect(bytesOf(from, size)).toHaveLength(size);
    expect(packed(Buffer.from(from), size - 1)).toBeUndefined();
  });

  it("are none when a program put a way to somewhere else in their place", () => {
    const other = path.join(root, "other");
    mkdirSync(other);
    writeFileSync(path.join(other, "a"), "x");
    chmodSync(other, 0o755);
    symlinkSync(other, path.join(root, "way"));
    expect(() => packed(Buffer.from(path.join(root, "way")), MOST)).toThrow(
      "Not a folder"
    );
    expect(statSync(other).mode % 0o1000).toBe(0o755);
    rmSync(other, { recursive: true });
  });

  // What is packed takes the place of the one before, which would be lost.
  it("are packed only when they would fit there again", () => {
    const fits = (blocks: number): boolean =>
      packed(Buffer.from(from), MOST, { block: 4096, blocks }) !== undefined;
    // Each takes whole blocks.
    writeFileSync(path.join(from, "a"), "x");
    writeFileSync(path.join(from, "b"), "x".repeat(4097));
    writeFileSync(path.join(from, "nothing"), "");
    expect([fits(2), fits(3)]).toStrictEqual([false, true]);
    // One with a hole in it is written whole, and one with two names twice.
    truncateSync(path.join(from, "a"), 10 * 4096);
    expect([fits(11), fits(12)]).toStrictEqual([false, true]);
    linkSync(path.join(from, "a"), path.join(from, "c"));
    expect([fits(21), fits(22)]).toStrictEqual([false, true]);
  });

  it("are as many as they may, folders too", async () => {
    const folders = Array.from({ length: PACKAGE.things }, (_, n) => `${n}`);
    for (const name of folders) {
      mkdirSync(path.join(from, name));
    }
    await comes(bytesOf(from) ?? Buffer.alloc(0));
    expect(readdirSync(to)).toHaveLength(PACKAGE.things);
    mkdirSync(path.join(from, "more"));
    expect(packed(Buffer.from(from), MOST)).toBeUndefined();
    rmSync(to, { recursive: true });
    mkdirSync(to);
    const lines = [...folders, "more"].flatMap((name) => [
      { folder: named(name) },
      { up: true },
    ]);
    await expect(comes(sealed(...lines, end))).rejects.toThrow("Not a package");
  }, 60_000);

  it("are taken only whole", async () => {
    writeFileSync(path.join(from, "a"), "x".repeat(5000));
    const bytes = bytesOf(from) ?? Buffer.alloc(0);
    const changed = Buffer.from(bytes);
    changed[2000] = 0;
    await expect(comes(changed)).rejects.toThrow(/./u);
    rmSync(path.join(to, "a"));
    await expect(comes(bytes.subarray(0, -1), bytes.length)).rejects.toThrow(
      /./u
    );
    rmSync(path.join(to, "a"));
    await expect(comes(bytes.subarray(0, 900), bytes.length)).rejects.toThrow(
      /./u
    );
  });

  it.each([
    ["a name that leads out", [...file("../out", "x"), end]],
    ["the folder above", [{ folder: named("..") }, ...file("out", "x"), end]],
    ["more ways up than down", [{ up: true }, ...file("out", "x"), end]],
    ["no name", [...file("", "x"), end]],
    ["the same file twice", [...file("a", "x"), ...file("a", "y"), end]],
    ["a folder that is left open", [{ folder: named("a") }, end]],
    ["something else", [{ link: named("a") }, end]],
    ["a size that is none", [{ changed: 0, file: named("a"), size: -1 }, end]],
    ["more after its end", [end, "x"]],
    ["no end", [...file("a", "x")]],
    ["a line without an end", ["x".repeat(PACKAGE.line + 1)]],
  ])("are not taken from a package with %s", async (_what, said) => {
    await expect(comes(sealed(...said))).rejects.toThrow(/./u);
    expect(readdirSync(root).toSorted()).toStrictEqual(["from", "to"]);
  });
});
