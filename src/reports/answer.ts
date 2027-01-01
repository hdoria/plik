// What an agent is told of a reading: first how it ended, then the rows. It
// always fits what the server that asks gives to the model (SERVICE_LIMITS.said
// in src/shared/agent-service-tools.ts), so that server never cuts it, and what
// is missing is said here, where it is known.
import { cut } from "../shared/cut";
import { headsOf } from "./catalog";
import type { Report } from "./catalog";
import type { Found } from "./database";
import { CELL } from "./statement";

export const ANSWER = 7000;

// How many rows there are takes up to three digits, and one is counted.
const DIGITS = 2;

export type ReadOutcome = "complete" | "cut" | "empty";

// One cell, and whether the end of it is missing. The database sent one
// character more than is shown, if it had it.
function shortened(cell: string | null): { cut: boolean; text: string | null } {
  const shown = cut(cell ?? "", CELL);
  return shown.cut
    ? { cut: true, text: `${shown.text}…` }
    : { cut: false, text: cell };
}

const MORE =
  "More rows matched than are here, so adding these up would give a wrong total. Narrow the filters, or say that the answer is incomplete.";
const NONE_FITS =
  "Something matched, but not even one row fits in an answer. Ask for less.";

export function answerOf(
  { at, report, source }: { at: Date; report: Report; source: string },
  { more, rows }: Found
): { outcome: ReadOutcome; text: string } {
  const head = { source, report: report.name, readAt: at.toISOString() };
  if (rows.length === 0) {
    return {
      outcome: "empty",
      text: JSON.stringify({
        ...head,
        result: "empty",
        meaning:
          "The report ran, and nothing matched. It is an answer, not a failure.",
      }),
    };
  }
  const say = (
    data: (string | null)[][],
    lacks: { cells: boolean; rows: boolean }
  ): string =>
    JSON.stringify({
      ...head,
      result: lacks.rows ? "cut" : "complete",
      rows: data.length,
      ...(lacks.rows ? { missing: data.length === 0 ? NONE_FITS : MORE } : {}),
      ...(lacks.cells
        ? { shortened: "A text that ends in … was longer." }
        : {}),
      columns: headsOf(report),
      data,
    });
  const data: (string | null)[][] = [];
  // Counted with everything that may have to be said, in its longest form.
  let room = ANSWER - say([[]], { cells: true, rows: true }).length - DIGITS;
  let cells = false;
  for (const row of rows) {
    const shown = row.map(shortened);
    const texts = shown.map(({ text }) => text);
    room -= JSON.stringify(texts).length + 1;
    if (room < 0) {
      break;
    }
    data.push(texts);
    cells ||= shown.some((cell) => cell.cut);
  }
  const lacks = { cells, rows: more || data.length < rows.length };
  return {
    outcome: lacks.rows ? "cut" : "complete",
    text: say(data, lacks),
  };
}
