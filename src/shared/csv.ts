// What separates the columns of a CSV. Where the comma is of the cents, as in
// Portuguese, Excel writes a semicolon. The one rule for the table a person
// opens (FileViewer.tsx) and for the text an agent gets of one
// (src/core/wiki-extract.ts).

type Separator = "," | ";";

// How many of each a line has, out of quotes. `lead`: how many more semicolons
// than commas, but for those that are likely of a value.
interface Line {
  ",": number;
  ";": number;
  lead: number;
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
  let line: Line = { ",": 0, ";": 0, lead: 0 };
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
        lines.push(line);
      }
      line = { ",": 0, ";": 0, lead: 0 };
      start = at + 1;
    } else if (!quoted && (letter === "," || letter === ";")) {
      line[letter] += 1;
      if (!isOfValue(text, at)) {
        line.lead += letter === ";" ? 1 : -1;
      }
    }
  }
  return lines;
}

// The most lines that have it the same number of times.
function alike(lines: readonly Line[], separator: Separator): number {
  const times = new Map<number, number>();
  for (const { [separator]: count } of lines) {
    if (count > 0) {
      times.set(count, (times.get(count) ?? 0) + 1);
    }
  }
  return Math.max(0, ...times.values());
}

// What separates columns is there the same number of times in most lines, under
// a title too. When both are, or none is, what is likely of a value doesn't
// count, and with none the first line tells.
export function csvSeparator(text: string): Separator {
  const lines = linesOf(text);
  const [semicolons, commas] = [alike(lines, ";"), alike(lines, ",")];
  const told = Math.max(semicolons, commas) * 2 > lines.length;
  if (told && semicolons !== commas) {
    return semicolons > commas ? ";" : ",";
  }
  let lead = 0;
  for (const line of told ? lines : lines.slice(0, 1)) {
    lead += line.lead;
  }
  return lead > 0 ? ";" : ",";
}
