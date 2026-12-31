import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { pullRequestProblems } from "../scripts/standard/pull-request.ts";

const root = path.resolve(import.meta.dirname, "..");
const script = path.join(root, "scripts/standard/pull-request.ts");
const TITLE = "fix(web): keep the draft";
const ENGLISH = `## Why

The draft of a message was lost when the page opened again.

## What changes

The draft is saved before the page closes.

## How to verify

\`npm run verify\` passed. Write a message, reload the page and read it again.
`;
const PORTUGUESE = `## Why

O rascunho da mensagem não ficava salvo quando a página abria de novo.

## What changes

O rascunho é salvo antes de a página fechar, e isso vale também para o celular.

## How to verify

Rode os testes, depois escreva uma mensagem e recarregue a página.
`;

let folder = "";

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "pull-request-text-"));
});

afterEach(() => {
  rmSync(folder, { force: true, recursive: true });
});

function check(event: unknown) {
  const file = path.join(folder, "event.json");
  writeFileSync(file, JSON.stringify(event));
  const { status, stderr } = spawnSync(process.execPath, [script], {
    encoding: "utf-8",
    env: { ...process.env, GITHUB_EVENT_PATH: file },
  });
  return { status, stderr };
}

test("a description in English with every section passes", () => {
  expect(pullRequestProblems(TITLE, ENGLISH)).toStrictEqual([]);
});

test("a description in Portuguese is refused, even under English headings", () => {
  expect(pullRequestProblems(TITLE, PORTUGUESE)).toStrictEqual([
    expect.stringContaining('"Why", "What changes", "How to verify"'),
  ]);
});

test.each([
  "fix(web): corrige o rascunho perdido",
  "fix(web): mostra quando a página abriu",
  "fix(web): corrige de novo",
])("the title %s is refused by itself", (title) => {
  expect(pullRequestProblems(title, ENGLISH)).toStrictEqual([
    expect.stringContaining("the title"),
  ]);
});

test.each([
  "refactor(api): de-duplicate requests",
  "fix(ui): size the icon in em units",
  "fix(cli): take -o as the output",
  "docs(api): document de facto behavior",
  "docs(api): document de jure requirements",
])("the title %s is English", (title) => {
  expect(pullRequestProblems(title, ENGLISH)).toStrictEqual([]);
});

test("one section in Portuguese is refused among others in English", () => {
  const body = ENGLISH.replace(
    "The draft of a message was lost when the page opened again.",
    "O rascunho não ficava salvo quando a página abria."
  );

  expect(pullRequestProblems(TITLE, body)).toStrictEqual([
    expect.stringContaining('Portuguese: "Why".'),
  ]);
});

test("a section may hold everything under headings of its own", () => {
  const body = ENGLISH.replace(
    "## What changes\n",
    "## What changes\n\n### Web\n"
  ).replace("## How to verify\n", "## How to verify\n\n### Tests\n");

  expect(pullRequestProblems(TITLE, body)).toStrictEqual([]);
});

test("headings inside a block of code are not sections", () => {
  const body = `\`\`\`md\n${ENGLISH.replaceAll("`", "")}\n\`\`\``;

  expect(pullRequestProblems(TITLE, body)).toHaveLength(3);
});

test("an emoji in fenced code does not fill an empty section that follows", () => {
  const body = ENGLISH.replace(
    "## How to verify\n\n`npm run verify` passed. Write a message, reload the page and read it again.\n",
    "```text\n🧪\n```\n\n## How to verify\n"
  );

  expect(pullRequestProblems(TITLE, body)).toStrictEqual([
    'the section "## How to verify" is missing or empty',
  ]);
});

test("the lines that GitHub ends its own way read the same", () => {
  expect(
    pullRequestProblems(TITLE, ENGLISH.replaceAll("\n", "\r\n"))
  ).toStrictEqual([]);
  expect(
    pullRequestProblems(TITLE, PORTUGUESE.replaceAll("\n", "\r\n"))
  ).toHaveLength(1);
});

test.each(["\n", "\r\n"])(
  "a quotation mark with no pair hides nothing after its paragraph (%j)",
  (end) => {
    const body = `${ENGLISH}\nOn a 5" screen.\n\nO rascunho da mensagem não ficava salvo.\n\nOn a 6" screen.\n`;

    expect(pullRequestProblems(TITLE, body.replaceAll("\n", end))).toHaveLength(
      1
    );
  }
);

test("a revert made on GitHub passes as it comes", () => {
  expect(
    pullRequestProblems(`Revert "${TITLE}"`, "Reverts example/repo#12")
  ).toStrictEqual([]);
});

test("a summary that a bot adds in English doesn't hide the Portuguese", () => {
  const summary = "This is the summary of what the change does and why. ";
  const body = `${PORTUGUESE}\n<!-- CURSOR_SUMMARY -->\n${summary.repeat(40)}\n<!-- /CURSOR_SUMMARY -->`;

  expect(pullRequestProblems(TITLE, body)).toHaveLength(1);
});

test.each([
  ["quotes", '"o curador está lendo a página, mas não terminou"'],
  ["curly quotes", "“você ainda não tem uma conta para isso”"],
  ["quotes over two lines", '"você ainda não tem\numa conta para isso"'],
  ["what a person reported", "> Não consigo entrar porque o código não chega"],
  ["code", "`não está mais só para você`"],
  ["a block", "```\nvocê não está mais aqui, só depois\n```"],
  ["a control's name", "**Esperando você para cada uma das mudanças**"],
  ["addresses", "Allow de.example.com, o.example.com and em/de/para.ts."],
])("the product's text in Portuguese may appear in %s", (_where, text) => {
  expect(pullRequestProblems(TITLE, `${ENGLISH}\n${text}\n`)).toStrictEqual([]);
});

test.each([
  ["Why", "## Why"],
  ["What changes", "## What changes"],
  ["How to verify", "## How to verify"],
])("a description without the section %s is refused", (name, heading) => {
  const without = ENGLISH.replace(heading, "## Notes");

  expect(pullRequestProblems(TITLE, without)).toStrictEqual([
    `the section "## ${name}" is missing or empty`,
  ]);
});

test("the template that nobody filled in is refused", () => {
  const template = readFileSync(
    path.join(root, ".github/pull_request_template.md"),
    "utf-8"
  );

  expect(pullRequestProblems(TITLE, template)).toHaveLength(3);
});

test("CI reads the title and the description from the event", () => {
  const good = check({ pull_request: { body: ENGLISH, title: TITLE } });
  const bad = check({ pull_request: { body: PORTUGUESE, title: TITLE } });
  const empty = check({ pull_request: { body: null, title: TITLE } });

  expect(good).toStrictEqual({ status: 0, stderr: "" });
  expect(bad.status).toBe(1);
  expect(bad.stderr).toContain("written in Portuguese");
  expect(empty.status).toBe(1);
});

test("an event with no pull request fails instead of passing", () => {
  expect(check({}).status).not.toBe(0);
});
