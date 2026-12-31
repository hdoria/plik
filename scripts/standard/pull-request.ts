// A pull request's title and description are in English and have the sections of .github/pull_request_template.md.
// CI reads them from the event. Before you open one: `npm run standard:pr -- "<title>" <file with the description>`.
import { readFileSync, realpathSync } from "node:fs";

// Common words that only one of the two languages has.
const PORTUGUESE = new Set(
  "não nao são está estão também então já até você uma um umas pela pelo pelas pelos quando porque onde mas depois antes sem para que foi ser tem das nos ao aos seu sua isso esta este essa esse ele ela muda mais só cada o de da".split(
    " "
  )
);
const ENGLISH = new Set(
  "the and of to is are was not with without that this when because where but after before from for it its by on in be has have which each only their there".split(
    " "
  )
);
// A name of the product left out of quotes is a few words among English ones.
const MAX_SHARE = 0.3;
const MIN_WORDS = 2;

const REQUIRED: readonly (readonly [string, RegExp])[] = [
  ["Why", /^(?:why|motivation)\b/iu],
  ["What changes", /^(?:what (?:changes|changed)|changes)\b/iu],
  [
    "How to verify",
    /^(?:how to (?:verify|validate|test|check)|verification|validation|tests)\b/iu,
  ],
];

const FENCE = /^(?<fence>```|~~~)[\s\S]*?^\k<fence>/gmu;

interface Section {
  content: string;
  heading: string;
}

// What the person wrote: no summary added by a bot, and nothing the template says to them.
function written(body: string): string {
  return body
    .replaceAll("\r\n", "\n")
    .replaceAll(
      /<!-- CURSOR_SUMMARY -->[\s\S]*?(?:<!-- \/CURSOR_SUMMARY -->|$)/gu,
      ""
    )
    .replaceAll(/<!--[\s\S]*?-->/gu, "");
}

// Each heading with all that is under it, the headings of a lower level too.
function sectionsOf(text: string): Section[] {
  // A comment in a block of code looks like a heading: the same length, with nothing to find.
  const outline = text.replaceAll(FENCE, (block) =>
    block.replaceAll(/[^\n]+/gu, (line) => "x".repeat(line.length))
  );
  const headings = [...outline.matchAll(/^(?<marks>#{1,6}) +(?<name>.+)$/gmu)];
  return headings.map((match, index) => {
    const level = match.groups?.marks?.length ?? 0;
    const next = headings
      .slice(index + 1)
      .find((other) => (other.groups?.marks?.length ?? 0) <= level);
    return {
      content: text.slice(match.index + match[0].length, next?.index),
      heading: match.groups?.name?.trim() ?? "",
    };
  });
}

// Without code, quotes, names of controls or addresses, which keep the product's own language.
function prose(text: string): string {
  return text
    .replaceAll(FENCE, " ")
    .replaceAll(/^ *>.*$/gmu, " ")
    .replaceAll(/`[^`\n]*`/gu, " ")
    .replaceAll(/"(?:[^"\n]|\n(?!\n))*"|“[^”]*”/gu, " ")
    .replaceAll(/\*\*[^*\n]*\*\*/gu, " ")
    .replaceAll(/\]\([^)\n]*\)|https?:\/\/\S+/gu, " ")
    .replaceAll(/[\w-]+(?:[./][\w-]+)+/gu, " ");
}

function isPortuguese(text: string, least = MIN_WORDS): boolean {
  // A word with a hyphen is one word: "de-duplicate" is English.
  // These Latin phrases are used in English too; their "de" says nothing about the language.
  const words =
    prose(text)
      .toLowerCase()
      .replaceAll(/(?<![\p{L}-])de[ \t]+(?:facto|jure)(?![\p{L}-])/gu, " ")
      .match(/(?<![\p{L}-])\p{L}+(?:-\p{L}+)*/gu) ?? [];
  const portuguese = words.filter((word) => PORTUGUESE.has(word)).length;
  const english = words.filter((word) => ENGLISH.has(word)).length;
  return portuguese >= least && portuguese / (portuguese + english) > MAX_SHARE;
}

export function pullRequestProblems(title: string, body: string): string[] {
  // The button on GitHub writes it, and a rollback can't wait for a description.
  if (title.startsWith('Revert "')) {
    return [];
  }
  const text = written(body);
  const sections = sectionsOf(text);
  // Each part by itself: a long one in English would hide a short one that is not.
  const parts = sections
    .filter(({ content }) => isPortuguese(content))
    .map(({ heading }) => `"${heading}"`);
  if (parts.length === 0 && isPortuguese(text)) {
    parts.push("the description");
  }
  if (isPortuguese(title, 1)) {
    parts.unshift("the title");
  }
  const problems =
    parts.length === 0
      ? []
      : [
          `written in Portuguese: ${parts.join(", ")}. Write it in English, and put the product's own text in quotes`,
        ];
  for (const [name, heading] of REQUIRED) {
    const isFilled = sections.some(
      (section) =>
        heading.test(section.heading) && section.content.trim() !== ""
    );
    if (!isFilled) {
      problems.push(`the section "## ${name}" is missing or empty`);
    }
  }
  return problems;
}

function readEvent(path: string): [string, string] {
  const event: unknown = JSON.parse(readFileSync(path, "utf-8"));
  const pull = new Map<string, unknown>(
    Object.entries(
      new Map<string, unknown>(Object.entries(event ?? {})).get(
        "pull_request"
      ) ?? {}
    )
  );
  const title = pull.get("title");
  if (typeof title !== "string") {
    throw new TypeError("The event has no pull request");
  }
  const body = pull.get("body");
  return [title, typeof body === "string" ? body : ""];
}

// Not import.meta.main, which the first Node 24s don't have: there this would check nothing and say nothing.
if (
  realpathSync(process.argv[1] ?? "") === realpathSync(import.meta.filename)
) {
  const [title, file] = process.argv.slice(2);
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (file === undefined && eventPath === undefined) {
    throw new Error('Usage: npm run standard:pr -- "<title>" <file>');
  }
  const texts: [string, string] =
    title !== undefined && file !== undefined
      ? [title, readFileSync(file, "utf-8")]
      : readEvent(eventPath ?? "");
  const problems = pullRequestProblems(...texts);
  for (const problem of problems) {
    console.error(`Pull request refused: ${problem}`);
  }
  if (problems.length > 0) {
    console.error(
      'See "Pull requests" in CONTRIBUTING.md. Edit the description and this check runs again by itself.'
    );
    process.exitCode = 1;
  }
}
