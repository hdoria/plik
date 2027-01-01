import { expect, test } from "vitest";

import { failing, talk } from "./helpers/probe-divider";

test("the test of the colors: android-lost", () => {
  const { total, failed } = failing(
    "android-lost",
    talk,
    "alignSelf: 'stretch', backgroundColor: T.border }} />;",
    "alignSelf: 'stretch', backgroundColor: T.accent }} />;"
  );
  expect(total).toBe(30);
  expect(failed).not.toStrictEqual([]);
}, 120_000);
