// What a person does on an agent's desktop (docs/adr/0021), as the acts its box
// knows (src/runner/desk/acts.ts): which key is one, how a long text is cut, and
// how many go in a request.
import { ACT_LIMITS } from "../../runner/desk/act-limits.ts";
import type { Act } from "../../runner/desk/acts.ts";
import { isQuick, keyOf } from "../../runner/desk/letters.ts";
import { DESK_LIMITS } from "../../shared/desks";

type Keys = Pick<
  KeyboardEvent,
  | "altKey"
  | "code"
  | "ctrlKey"
  | "getModifierState"
  | "isComposing"
  | "key"
  | "metaKey"
  | "shiftKey"
>;

// By their names on a page, which are the box's too once in small letters.
const NAMED =
  /^(?:Arrow(?:Down|Left|Right|Up)|Backspace|Delete|End|Enter|Escape|F(?:[1-9]|1[0-2])|Home|Insert|Page(?:Down|Up)|Tab)$/u;
// What Cmd does on the desktop, which knows only Ctrl. Any other stays the
// person's own: Cmd+Q closes PopOS, not what is open there.
const WITH_COMMAND = new Set("abcfiosuxyz");

// The key as it is on the keyboard, for one that writes no Latin letter.
const letterOf = ({ code, key }: Keys): string | undefined => {
  if (key === " ") {
    return "space";
  }
  return /^[!-~]$/u.test(key)
    ? key.toLowerCase()
    : /^(?:Key|Digit)(?<one>[\dA-Z])$/u.exec(code)?.groups?.one?.toLowerCase();
};

const HELD = ["alt", "ctrl", "shift"] as const;
const heldOf = (
  is: Record<(typeof HELD)[number], boolean>
): (typeof HELD)[number][] => HELD.filter((one) => is[one]);

// AltGr writes, though Windows also says Ctrl and Alt for it.
function modifiersOf(
  e: Keys,
  mac: boolean
): { alt: boolean; command: boolean; ctrl: boolean } {
  const writes = e.getModifierState("AltGraph");
  const command = mac && e.metaKey && !e.ctrlKey;
  return {
    alt: e.altKey && !writes,
    command,
    ctrl: command || (e.ctrlKey && !writes),
  };
}

// paste: the text comes with the event that follows. Undefined: it isn't one to
// press there. It writes, and the field that has the keyboard hears it, with the
// accents put together, or it is of the person's own computer.
export function pressOf(e: Keys, mac: boolean): Act | "paste" | undefined {
  const { alt, command, ctrl } = modifiersOf(e, mac);
  if (e.isComposing || (e.metaKey && !command)) {
    return undefined;
  }
  const held = heldOf({ alt, ctrl, shift: e.shiftKey });
  if (e.key === "Enter" && held.length === 0) {
    // As a text, so that the box waits for the line to end before what follows.
    return { do: "type", text: "\n" };
  }
  if (NAMED.test(e.key)) {
    return { do: "key", key: e.key.toLowerCase(), with: held };
  }
  // On a Mac, Option writes.
  if (!ctrl && (!alt || mac)) {
    return undefined;
  }
  const key = letterOf(e);
  if (key === "v" && !alt && (command || !mac)) {
    return "paste";
  }
  return key === undefined || (command && !WITH_COMMAND.has(key))
    ? undefined
    : { do: "key", key, with: held };
}

const slowIn = (text: string): number =>
  Array.from(text, isQuick).filter((one) => !one).length;

const fits = (text: string): boolean =>
  text.length <= ACT_LIMITS.text && slowIn(text) <= ACT_LIMITS.slow;

// A text of any length, in parts that each fit in a request. What no key makes,
// as the marks some programs copy with a text, isn't in them: the box refuses
// the whole of a text that has one.
export function typeActs(text: string): Act[] {
  const parts: string[] = [];
  let part = "";
  let slow = 0;
  for (const character of text.replaceAll(/\r\n?/gu, "\n").normalize("NFC")) {
    if (keyOf(character) === undefined) {
      continue;
    }
    const more = isQuick(character) ? 0 : 1;
    if (
      part.length + character.length > ACT_LIMITS.text ||
      slow + more > ACT_LIMITS.slow
    ) {
      parts.push(part);
      part = "";
      slow = 0;
    }
    part += character;
    slow += more;
  }
  return [...parts, part]
    .filter((one) => one !== "")
    .map((one) => ({ do: "type", text: one }));
}

// Two that do the same as one, or undefined. Only the last place of a hand that
// moves matters, and a wheel turned twice is turned further.
function together(last: Act, next: Act): Act | undefined {
  if (last.do === "move" && next.do === "move") {
    return next;
  }
  if (last.do === "type" && next.do === "type") {
    const text = last.text + next.text;
    return fits(text) ? { do: "type", text } : undefined;
  }
  if (last.do === "scroll" && next.do === "scroll") {
    const down = last.down + next.down;
    return Math.sign(last.down) === Math.sign(next.down) &&
      Math.abs(down) <= ACT_LIMITS.scroll
      ? { ...next, down }
      : undefined;
  }
  return undefined;
}

export function added(waiting: readonly Act[], next: Act): Act[] {
  const last = waiting.at(-1);
  const one = last === undefined ? undefined : together(last, next);
  return one === undefined
    ? [...waiting, next]
    : [...waiting.slice(0, -1), one];
}

// How many of them, from the first, go in one request: the box types only so
// much in the time the server waits for it.
export function manyOf(waiting: readonly Act[]): number {
  let text = "";
  let many = 0;
  for (const act of waiting.slice(0, DESK_LIMITS.acts)) {
    text += act.do === "type" ? act.text : "";
    if (!fits(text)) {
      break;
    }
    many += 1;
  }
  return many;
}

export const lettersIn = (waiting: readonly Act[]): number =>
  waiting.reduce((n, act) => n + (act.do === "type" ? act.text.length : 0), 0);
