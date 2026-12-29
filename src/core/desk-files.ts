// Which copy of a desktop's files the server opens by itself, and when somebody
// has to choose (docs/adr/0021, "Em qual executor ela mora"). It never opens an
// empty desktop in the place of files, nor files it can't tell are the last ones.
import type { Copy, Mark } from "../runner/wire.ts";

// What the server wrote down of one agent's files.
export interface Known {
  // Every mark it gave a runner since `valid` was chosen or made, whether or not
  // a copy came of it.
  given: readonly Mark[];
  // The greatest number it ever gave, or saw on a runner.
  last: number;
  // The database came back from a backup, so all of this may be old.
  unsure: boolean;
  // The copy the desktop begins with. Unset, it begins empty.
  valid?: Mark | undefined;
}

// Of a desktop that never kept any.
export const NONE: Known = { given: [], last: 0, unsure: false };

// Whether there may be a copy that counts, so that it opens nowhere else.
export const isLivedIn = ({ given, valid }: Known): boolean =>
  valid !== undefined || given.length > 0;

// opens: with this one, or empty when unset. notes: a copy it hadn't heard of,
// which counts from now on. asks: whoever may delete the desktop has to choose
// first. gone: there was a copy, and that runner has none. other: it has one that
// can't be told to be the last.
export type Opening =
  | { asks: "gone" | "other"; kept?: Copy | undefined }
  | { notes?: Copy; opens?: string | undefined };

// kept: what the runner has.
export function opening(known: Known, kept: Copy | undefined): Opening {
  const { given, unsure, valid } = known;
  if (unsure) {
    return { asks: kept === undefined ? "gone" : "other", kept };
  }
  if (kept?.id === valid?.id) {
    return { opens: valid?.id };
  }
  if (kept === undefined) {
    return { asks: "gone" };
  }
  // The server stopped before it wrote down that this one was made.
  const isOurs = given.some(({ id, n }) => id === kept.id && n === kept.n);
  return isOurs && kept.n > (valid?.n ?? 0)
    ? { notes: kept, opens: kept.id }
    : { asks: "other", kept };
}

// The marks of the next copy and of the one the runner makes by itself, to be
// written down before they are given. No number is given twice, and no id at all.
export function nextMarks(
  { given, last }: Pick<Known, "given" | "last">,
  newId: () => string
): { known: Pick<Known, "given" | "last">; mark: Mark; spare: Mark } {
  const mark = { id: newId(), n: last + 1 };
  const spare = { id: newId(), n: last + 2 };
  return {
    known: { given: [...given, mark, spare], last: spare.n },
    mark,
    spare,
  };
}

// Once a copy was made, or is taken for the last one. A mark that comes before it
// can't be of a newer one, and one after it still can.
export const counted = (known: Known, copy: Mark): Known => ({
  given: known.given.filter(({ n }) => n > copy.n),
  last: Math.max(known.last, copy.n),
  unsure: false,
  valid: { id: copy.id, n: copy.n },
});

// Somebody chose: this copy, or to begin empty. What was given before is of
// nobody any more, so a copy left behind is never opened by itself.
export const chosen = (
  { last }: Known,
  { kept, takes }: { kept: Copy | undefined; takes: boolean }
): Known => ({
  given: [],
  last: Math.max(last, kept?.n ?? 0),
  unsure: false,
  valid: takes && kept !== undefined ? { id: kept.id, n: kept.n } : undefined,
});
