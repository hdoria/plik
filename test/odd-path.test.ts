// Which addresses the server refuses before any route reads them
// (src/server/odd-path.ts). That it does is in postgres-odd-path.test.ts.
import { describe, expect, it } from "vitest";

import { isOddPath } from "../src/server/odd-path";

describe("an address that a proxy may read as another", () => {
  it.each([
    ["two slashes, the first read as a host", "//a/pair"],
    ["only two slashes", "//"],
    ["a backslash read as the second", "/\\a/pair"],
    ["a backslash read as a step", "/runner/x\\..\\..\\pair"],
    ["a host of its own", "http://a/pair"],
    ["no path at all", "*"],
    ["going back over nothing", "/runner//../pair"],
    ["the same, written in other letters", "/runner//%2E%2e/pair"],
  ])("has %s", (_what, asked) => {
    expect(isOddPath(asked)).toBeTruthy();
  });

  it.each([
    undefined,
    "/",
    "/?invite=a//b&to=\\c/../d",
    "/runner/live?job=1",
    "/a//b",
    "/artifact/a1/../a2/plan..v2.csv",
    "/.well-known/x",
    "/doc/a%5Cb",
    "/#//..",
  ])("is not %s", (asked) => {
    expect(isOddPath(asked)).toBeFalsy();
  });
});
