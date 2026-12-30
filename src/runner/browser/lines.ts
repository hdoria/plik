// Inside the browser box (ADR 0017). Only this module speaks to Browser. The
// server chooses the line and the turn, never the page or the model. A person
// taking control must not wait behind a picture or an agent's navigation.
import { once } from "node:events";
import type { Duplex } from "node:stream";

import { firstLine, isRecord, isTurn, lineOf } from "../protocol.ts";
import type { Browser, PersonInput, Step } from "./browser.ts";
import { isKey } from "./hands.ts";
import { PAGE_LIMITS } from "./page-scripts.ts";
import { RefusalError } from "./refusal.ts";

const REQUEST = 32_000;
const STILL_MS = 20_000;
const MOST_IDS = 10;

const fraction = (v: unknown): v is number =>
  typeof v === "number" && v >= 0 && v <= 1;

const distance = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v !== 0;

function inputOf(v: Record<string, unknown>): PersonInput | undefined {
  const { kind, x, y, text, key, down } = v;
  if (kind === "text" && typeof text === "string" && text !== "") {
    return { kind, text };
  }
  if (kind === "key" && isKey(key)) {
    return { key, kind };
  }
  if (fraction(x) && fraction(y)) {
    if (kind === "click") {
      return { kind, x, y };
    }
    if (kind === "scroll" && distance(down)) {
      return { down, kind, x, y };
    }
  }
  return undefined;
}

function stepOf(v: Record<string, unknown>): Step | undefined {
  const { do: act, url, key, down, ref, text, enter = false } = v;
  if (act === "look" || act === "back") {
    return { do: act };
  }
  if (act === "open" && typeof url === "string") {
    return { do: act, url };
  }
  if (act === "key" && isKey(key)) {
    return { do: act, key };
  }
  if (act === "scroll" && distance(down)) {
    return { do: act, down };
  }
  if (
    typeof ref !== "number" ||
    !Number.isInteger(ref) ||
    ref < 1 ||
    ref > PAGE_LIMITS.elements
  ) {
    return undefined;
  }
  if (act === "click") {
    return { do: act, ref };
  }
  return act === "type" &&
    typeof text === "string" &&
    typeof enter === "boolean"
    ? { do: act, enter, ref, text }
    : undefined;
}

const idsOf = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= MOST_IDS &&
  v.every(
    (id: unknown) => typeof id === "string" && /^[1-9]\d{0,15}$/u.test(id)
  ) &&
  new Set(v).size === v.length;

// Chrome may add its screen colour profile (APP2 after JFIF). Send the
// same baseline JPEG that DeskScreen already knows how to check.
const JFIF = 0xff_e0;
const APP2 = 0xff_e2;
const ICC = Buffer.from("ICC_PROFILE\0");
function withoutProfile(jpeg: Buffer): Buffer {
  if (jpeg.length < 6 || jpeg.readUInt16BE(2) !== JFIF) {
    return jpeg;
  }
  const at = 4 + jpeg.readUInt16BE(4);
  if (at + 4 > jpeg.length || jpeg.readUInt16BE(at) !== APP2) {
    return jpeg;
  }
  const end = at + 2 + jpeg.readUInt16BE(at + 2);
  if (
    end > jpeg.length ||
    end < at + 4 + ICC.length ||
    !jpeg.subarray(at + 4, at + 4 + ICC.length).equals(ICC)
  ) {
    return jpeg;
  }
  return Buffer.concat([jpeg.subarray(0, at), jpeg.subarray(end)]);
}

interface Reply {
  header: object;
  jpeg?: Buffer;
}

type Answer = (
  turn: number,
  request: Record<string, unknown>
) => Promise<Reply>;
type Line = (link: Duplex) => Promise<void>;

const refused = (error: string): Reply => ({ header: { error, ok: false } });
const invalid = refused("invalid");

async function reply(answer: Answer, request: unknown): Promise<Reply> {
  if (!isRecord(request) || !isTurn(request.turn)) {
    return invalid;
  }
  try {
    return await answer(request.turn, request);
  } catch (error) {
    return refused(error instanceof RefusalError ? error.code : "broken");
  }
}

async function writeReply(
  link: Duplex,
  header: object,
  jpeg?: Buffer
): Promise<void> {
  const ready = link.write(lineOf(header));
  if (jpeg === undefined ? ready : link.write(jpeg)) {
    return;
  }
  const drained = new AbortController();
  try {
    await Promise.race(
      ["drain", "close"].map(async (event) => {
        await once(link, event, { signal: drained.signal });
      })
    );
  } finally {
    drained.abort();
  }
}

// One answer at a time, including the bytes after a picture's header. A slow
// reader or a broken line can't leave an unbounded queue or a listener behind.
function lineOfRequests(answer: Answer): Line {
  return async (link) => {
    try {
      while (!link.destroyed && !link.readableEnded) {
        // oxlint-disable-next-line no-await-in-loop -- one request at a time
        const request: unknown = JSON.parse(await firstLine(link, REQUEST));
        // oxlint-disable-next-line no-await-in-loop -- in order
        const { header, jpeg } = await reply(answer, request);
        if (link.destroyed) {
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- the reader sets the pace
        await writeReply(link, header, jpeg);
      }
    } catch {
      // An incomplete or malformed line can contain what somebody typed.
    } finally {
      link.destroy();
    }
  };
}

type Session = Pick<
  Browser,
  "act" | "begin" | "decide" | "handBack" | "input" | "picture" | "take"
>;

export function browserLines(browser: Session): ReadonlyMap<string, Line> {
  const control: Answer = async (turn, { op }) => {
    if (op === "handBack") {
      const view = await browser.handBack(turn);
      return { header: { ok: true, turn, view } };
    }
    if (op !== "take" && op !== "begin") {
      return invalid;
    }
    await browser[op](turn);
    return { header: { ok: true, turn } };
  };
  const screen: Answer = async (turn, { after }) => {
    if (
      typeof after !== "number" ||
      !Number.isSafeInteger(after) ||
      after < 0
    ) {
      return invalid;
    }
    const picture = await browser.picture(turn, after, STILL_MS);
    const jpeg = picture && withoutProfile(picture.jpeg);
    const seq = picture?.seq ?? after;
    return { header: { ok: true, seq, size: jpeg?.length ?? 0, turn }, jpeg };
  };
  const hands: Answer = async (turn, request) => {
    const input = inputOf(request);
    if (!input) {
      return invalid;
    }
    await browser.input(turn, [input]);
    return { header: { ok: true, turn } };
  };
  const agent: Answer = async (turn, request) => {
    const step = stepOf(request);
    if (!step) {
      return invalid;
    }
    const view = await browser.act(turn, step);
    return { header: { ok: true, turn, view } };
  };
  const decision: Answer = async (turn, { ids }) => {
    if (!idsOf(ids)) {
      return invalid;
    }
    const result = await browser.decide(turn, ids);
    return { header: { ok: true, turn, ...result } };
  };
  return new Map([
    ["agent", lineOfRequests(agent)],
    ["control", lineOfRequests(control)],
    ["decision", lineOfRequests(decision)],
    ["hands", lineOfRequests(hands)],
    ["screen", lineOfRequests(screen)],
  ]);
}
