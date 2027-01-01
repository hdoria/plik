import { expect, test } from "vitest";

import { chat, failing } from "./helpers/probe-divider";

test("the test of the colors: mine-without-white", () => {
  const { total, failed } = failing(
    "mine-without-white",
    chat,
    "quiet: .white, ",
    ""
  );
  expect(total).toBe(30);
  expect(failed).not.toStrictEqual([]);
}, 120_000);
