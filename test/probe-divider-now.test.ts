import { expect, test } from "vitest";

import { failing } from "./helpers/probe-divider";

test("the test of the colors: now", () => {
  const { total, failed } = failing("now");
  expect(total).toBe(30);
  expect(failed).toStrictEqual([]);
}, 120_000);
