// Reads the windows for whoever holds it (eyes.ts), one request a line and one
// answer a line. What it reads was written by programs that a file may have taken
// over, so it does so as the screen's user, who can do nothing to the box's own
// program, and is ended when it takes too long.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { isRecord, lineOf } from "../protocol.ts";
import { become } from "./become.ts";
import { Bus } from "./bus.ts";
import type { Look, ProgramName, Secret, Titled } from "./look.ts";
import { SCREEN } from "./programs.ts";
import { isLoose, isNote, lookFrom, titled } from "./sight.ts";
import { isIn, Tree } from "./tree.ts";
import { Windows } from "./windows.ts";
import type { Place } from "./windows.ts";

become(SCREEN);

// By the name the kernel has for the process.
const PROGRAM_OF: ReadonlyMap<string, ProgramName> = new Map([
  ["mousepad", "text"],
  ["pcmanfm", "files"],
  ["qpdfview", "pdf"],
  ["ristretto", "images"],
  ["soffice.bin", "office"],
]);
const programOf = (pid: number): ProgramName | undefined => {
  try {
    return PROGRAM_OF.get(readFileSync(`/proc/${pid}/comm`, "utf-8").trim());
  } catch {
    // It ended meanwhile.
    return undefined;
  }
};

const screen = await Windows.open();
let bus: Bus | undefined;

const windowsOf = async (tree: Tree) => {
  const programs = await tree.programs();
  const all = await Promise.all(
    programs.map(async ({ at, pid }) => {
      const program = programOf(pid);
      const windows = program === undefined ? [] : await tree.windows(at);
      return windows.map((window) => ({ ...window, pid, program }));
    })
  );
  return all
    .flat()
    .flatMap(({ program, ...one }) =>
      program === undefined || isNote(one.node) ? [] : [{ ...one, program }]
    );
};

// What is known of a window whose program doesn't answer.
const silent = async (pid: number | undefined): Promise<Titled | undefined> => {
  const program = pid === undefined ? undefined : programOf(pid);
  const all = program === undefined ? [] : await screen.all();
  const name = all.findLast((one) => one.pid === pid)?.title;
  return program !== undefined && name !== undefined
    ? titled({ name }, program)
    : undefined;
};

// And of the window in front, its process and where it is, with its frame, and
// the process of the menu that is over all of them.
const look = async (): Promise<{
  at?: Place | undefined;
  look: Look;
  over?: number | undefined;
  pid?: number | undefined;
  secret: Secret;
}> => {
  // A program can end this one, with an answer that is too large.
  bus = bus?.isOpen === true ? bus : await Bus.open();
  const tree = new Tree(bus.ask);
  const pid = await screen.front();
  const windows = await windowsOf(tree);
  const shown = windows.filter(({ node }) => isIn(node, "showing"));
  const framed = shown.filter((one) => one.pid === pid && !isLoose(one.node));
  const front =
    framed.findLast(({ node }) => isIn(node, "active")) ?? framed.at(-1);
  // The menu of another program that was left open takes the keys, whatever is in
  // front.
  const loose = shown.filter(({ node }) => isLoose(node));
  // Of its own, some programs say only what is in the menu, and no window.
  const over = loose.find((one) => one.pid !== pid)?.pid ?? pid;
  const parts = await Promise.all(
    shown
      .filter((one) => (isLoose(one.node) ? one.pid === over : one === front))
      .map(async ({ at, node }) => await tree.whole(at, node))
  );
  const others = windows
    .filter(
      (one) =>
        one !== front &&
        !isLoose(one.node) &&
        (isIn(one.node, "showing") || isIn(one.node, "iconified"))
    )
    .map(({ node, program }): Titled => titled(node, program));
  if (tree.isLate) {
    // What it didn't answer in time may still come.
    bus.end();
  }
  return {
    at: front?.node.at,
    look: lookFrom({
      front:
        front === undefined
          ? await silent(pid)
          : titled(front.node, front.program),
      isCut: tree.isCut,
      parts,
      windows: others,
    }),
    over,
    pid: front?.pid,
    secret: tree.secret,
  };
};

const answer = async (asked: unknown): Promise<unknown> => {
  const { do: does, x, y } = isRecord(asked) ? asked : {};
  if (does === "under") {
    return (await screen.under(Number(x), Number(y))) ?? null;
  }
  if (does === "windows") {
    const all = await screen.all();
    return all.flatMap(({ id, pid, title }) => {
      const program = programOf(pid);
      return program === undefined
        ? []
        : [{ ...titled({ name: title }, program), id, pid }];
    });
  }
  return await look();
};

for await (const line of createInterface({ input: process.stdin })) {
  const asked: unknown = JSON.parse(line);
  process.stdout.write(lineOf(await answer(asked)));
}
// Whoever held it is gone.
screen.end();
bus?.end();
