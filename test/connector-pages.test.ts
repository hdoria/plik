import { afterEach, describe, expect, it, vi } from "vitest";

import { ConnectorPages } from "../src/core/postgres/connector-pages";

const tool = {
  description: "A page",
  inputSchema: { properties: { cursor: { type: "string" } } },
  name: "list_projects",
  reads: true,
};
const filters = { limit: 10, workspace: "one" };
const resume = { ...filters, cursor: "popos:continue" };

describe("connector pagination", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("requires a published result and exact scope and filters, then expires", () => {
    vi.useFakeTimers();
    const pages = new ConnectorPages();
    const start = pages.prepare("a", tool, filters);
    const progress = start?.progress?.('{"nextCursor":"two"}');
    expect(pages.prepare("a", tool, resume)).toBeUndefined();
    if (!progress) {
      throw new Error("missing progress");
    }
    pages.published([{ progress }]);
    expect(pages.prepare("b", tool, resume)).toBeUndefined();
    expect(
      pages.prepare("a", tool, { ...resume, workspace: "two" })
    ).toBeUndefined();
    expect(
      pages.prepare("a", { ...tool, name: "list_tasks" }, resume)
    ).toBeUndefined();
    expect(pages.prepare(undefined, tool, resume)).toBeUndefined();
    expect(pages.prepare("a", tool, filters)?.args).toStrictEqual(filters);
    expect(
      pages.prepare("a", tool, {
        workspace: "one",
        limit: 10,
        cursor: resume.cursor,
      })?.args.cursor
    ).toBe("two");
    vi.advanceTimersByTime(30 * 60_000);
    expect(pages.prepare("a", tool, resume)).toBeUndefined();
  });

  it("keeps array filters apart from objects", () => {
    const pages = new ConnectorPages();
    const progress = pages
      .prepare("a", tool, { query: {} })
      ?.progress?.('{"nextCursor":"two"}');
    if (!progress) {
      throw new Error("missing page");
    }
    pages.published([{ progress }]);
    expect(
      pages.prepare("a", tool, { query: [], cursor: resume.cursor })
    ).toBeUndefined();
  });

  it("keeps the last page of a reply and ignores stale concurrent answers", () => {
    const pages = new ConnectorPages();
    const save = (cursor: string, next: string | null) => {
      const progress = pages
        .prepare("a", tool, { ...filters, cursor })
        ?.progress?.(JSON.stringify({ nextCursor: next }));
      if (!progress) {
        throw new Error("missing page");
      }
      return { progress };
    };
    const stale = save("one", "two");
    pages.published([stale, save("two", "three")]);
    pages.published([stale]);
    expect(pages.prepare("a", tool, resume)?.args.cursor).toBe("three");
    pages.published([save("three", null)]);
    pages.published([stale]);
    expect(pages.prepare("a", tool, resume)).toBeUndefined();
  });

  it("rejects malformed, redacted, repeating and oversized cursors", () => {
    const pages = new ConnectorPages();
    const read = pages.prepare("a", tool, { cursor: "one" });
    expect(read?.progress?.("bad json")).toBeUndefined();
    for (const nextCursor of [
      [],
      "",
      "one",
      resume.cursor,
      "[removed]",
      "z".repeat(2010),
      "\0",
    ]) {
      expect(read?.progress?.(JSON.stringify({ nextCursor }))).toBeUndefined();
    }
    expect(
      pages.prepare("a", { ...tool, inputSchema: {} }, resume)
    ).toBeUndefined();
  });
});
