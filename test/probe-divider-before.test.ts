import { expect, test } from "vitest";

import { components, failing } from "./helpers/probe-divider";

test("the test of the colors: before", () => {
  const { total, failed } = failing(
    "before",
    components,
    "Divider().overlay(quiet ?? Color.clear)\n        }",
    "Divider()\n        }"
  );
  expect(total).toBe(30);
  expect(failed).toHaveLength(3);
}, 120_000);
