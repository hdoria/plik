// The history of versions, read when the news open (src/renderer/src/changelog.ts).
import { afterEach, describe, expect, it, vi } from "vitest";

import { readChangelog } from "../src/renderer/src/changelog";
import { NoAnswer } from "../src/renderer/src/rpc-errors";

const HISTORY = "# Changelog\n\n## [0.9.0] - 2026-12-24\n\n### Added\n";

const answering = (answer: () => Promise<Response>) => {
  const asked = vi.fn<typeof fetch>(answer);
  vi.stubGlobal("fetch", asked);
  return asked;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reading the history of versions", () => {
  it("asks for the app's own file, with a time limit, and gives its text", async () => {
    const asked = answering(
      async () => await Promise.resolve(new Response(HISTORY))
    );
    await expect(readChangelog()).resolves.toBe(HISTORY);
    const [address, options] = asked.mock.calls[0] ?? [];
    expect(address).toMatch(/CHANGELOG\.md/u);
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });

  it("says that nothing came when the network loses it", async () => {
    answering(
      async () => await Promise.reject(new TypeError("Failed to fetch"))
    );
    await expect(readChangelog()).rejects.toBeInstanceOf(NoAnswer);
  });

  it("says that nothing came when the text is lost halfway", async () => {
    const cut = new ReadableStream({
      start: (to) => {
        to.enqueue(new TextEncoder().encode(HISTORY));
        to.error(new TypeError("network error"));
      },
    });
    answering(async () => await Promise.resolve(new Response(cut)));
    await expect(readChangelog()).rejects.toBeInstanceOf(NoAnswer);
  });

  // Taken for the history, any of these would read as a version with no news.
  it.each([
    ["a file that is gone", new Response("not found", { status: 404 })],
    ["a server that is away", new Response(HISTORY, { status: 502 })],
    ["another page in its place", new Response("<!doctype html><p>Sign in")],
    ["nothing at all", new Response("")],
  ])("takes %s for no answer", async (_what, answer) => {
    answering(async () => await Promise.resolve(answer));
    await expect(readChangelog()).rejects.toBeInstanceOf(NoAnswer);
  });
});
