import { expect, test } from "vitest";

import { components, failing } from "./helpers/probe-divider";

test("the test of the colors: white-reply", () => {
  const { total, failed } = failing(
    "white-reply",
    components,
    "Divider().overlay(quiet ?? Color.clear)\n        }",
    "Divider().overlay(quiet ?? Color.white)\n        }"
  );
  expect(total).toBe(30);
  expect(failed).not.toStrictEqual([]);
}, 120_000);
