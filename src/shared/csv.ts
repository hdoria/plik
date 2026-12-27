// What separates the columns of a CSV. Where the comma is of the cents, as in
// Portuguese, Excel writes a semicolon. The one rule for the table a person
// opens (FileViewer.tsx) and for the text an agent gets of one
// (src/core/wiki-extract.ts).

type Separator = "," | ";";

// Which of the two a line has, out of quotes. `plain`: the ones that aren't
// likely of a value.
interface Line {
  all: Set<Separator>;
  plain: Set<Separator>;
}

// Enough to tell.
const LINES = 100;

const isDigit = (letter = ""): boolean => /^\d$/u.test(letter);

// As in 1,50 and in "Recife, PE".
const isOfValue = (text: string, at: number): boolean =>
  text[at + 1] === " " ||
  (text[at] === "," && isDigit(text[at - 1]) && isDigit(text[at + 1]));

// The first lines that aren't blank.
function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let line: Line = { all: new Set(), plain: new Set() };
  let start = 0;
  let quoted = false;
  for (let at = 0; at <= text.length && lines.length < LINES; at += 1) {
    const letter = text[at];
    if (letter === '"') {
      quoted = !quoted;
    } else if (
      letter === undefined ||
      (!quoted && (letter === "\n" || letter === "\r"))
    ) {
      if (text.slice(start, at).trim() !== "") {
        // With no comma in the line, one before a space is of the columns too.
        if (line.all.has(";") && !line.all.has(",")) {
          line.plain.add(";");
        }
        lines.push(line);
      }
      line = { all: new Set(), plain: new Set() };
      start = at + 1;
    } else if (!quoted && (letter === "," || letter === ";")) {
      line.all.add(letter);
      if (!isOfValue(text, at)) {
        line.plain.add(letter);
      }
    }
  }
  return lines;
}

const linesWith = (lines: readonly Line[], separator: Separator): number =>
  lines.filter(({ all }) => all.has(separator)).length;

// The first line with a plain one tells, so a title above the columns doesn't.
// A plain comma there is always of the columns. A semicolon may still be of a
// value: it has to be in most lines from there on, and in no fewer than the
// comma is.
export function csvSeparator(text: string): Separator {
  const lines = linesOf(text);
  const first = lines.findIndex(({ plain }) => plain.size > 0);
  if (first === -1 || lines[first]?.plain.has(",") === true) {
    return ",";
  }
  const table = lines.slice(first);
  const semicolons = linesWith(table, ";");
  return semicolons * 2 > table.length && semicolons >= linesWith(lines, ",")
    ? ";"
    : ",";
}
