import { expect, test } from "vitest";

import { chat, failing } from "./helpers/probe-divider";

test("the test of the colors: white-for-another", () => {
  const { total, failed } = failing(
    "white-for-another",
    chat,
    "MarkdownView(text: text).foregroundStyle(Theme.text)",
    "MarkdownView(text: text, quiet: .white).foregroundStyle(Theme.text)"
  );
  expect(total).toBe(30);
  expect(failed).not.toStrictEqual([]);
}, 120_000);
