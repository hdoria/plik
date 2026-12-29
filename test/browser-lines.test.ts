// The browser side of an attachment. The whole trip, on Chromium, is in
// runner-live.test.ts with AGENT_BROWSER_PROOF=1.
import { duplexPair } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import type { Browser } from "../src/runner/browser/browser.ts";
import { browserLines } from "../src/runner/browser/lines.ts";
import { RefusalError } from "../src/runner/browser/refusal.ts";
import { lineOf, readLine } from "../src/runner/protocol.ts";

const session = () => ({
  act: vi.fn<Browser["act"]>(),
  begin: vi.fn<Browser["begin"]>(),
  decide: vi.fn<Browser["decide"]>(),
  handBack: vi.fn<Browser["handBack"]>(),
  input: vi.fn<Browser["input"]>(),
  picture: vi.fn<Browser["picture"]>(),
  take: vi.fn<Browser["take"]>(),
});

function attach(name: string) {
  const browser = session();
  const serve = browserLines(browser).get(name);
  if (!serve) {
    throw new Error("No line");
  }
  const [here, there] = duplexPair();
  const done = serve(there);
  return {
    ask: async (words: unknown) => {
      here.write(lineOf(words));
      return await readLine(here);
    },
    browser,
    done,
    here,
    there,
  };
}

describe("browser lines", () => {
  it.each([
    ["hands", { kind: "click", turn: 1, x: 0, y: 2 }],
    ["hands", { kind: "text", text: 1, turn: 1 }],
    ["hands", { kind: "key", key: "f12", turn: 1 }],
    ["hands", { kind: "scroll", down: 0, x: 0, y: 0, turn: 1 }],
    ["agent", { do: "key", key: "unknown", turn: 1 }],
    ["hands", { kind: "scroll", turn: 1, x: 0, y: 0 }],
    ["screen", { after: -1, turn: 1 }],
    ["screen", { after: 0, turn: 0 }],
    ["agent", { do: "click", ref: "1", turn: 1 }],
    ["agent", { do: "type", enter: 1, ref: 1, text: "a", turn: 1 }],
    ["agent", { op: "take", turn: 2 }],
    ["control", { op: "take", turn: 1.5 }],
    ["control", { op: "close", turn: 1 }],
    ["decision", { ids: ["1", "1"], turn: 1 }],
    ["decision", { ids: [1], turn: 1 }],
    ["decision", { ids: ["1"] }],
  ] as const)("refuses an invalid request on %s: %j", async (line, request) => {
    const { ask, browser, here } = attach(line);
    await expect(ask(request)).resolves.toStrictEqual({
      error: "invalid",
      ok: false,
    });
    for (const call of Object.values(browser)) {
      expect(call).not.toHaveBeenCalled();
    }
    here.destroy();
  });

  it("passes only what was asked, in order, without repeating a failed input", async () => {
    const { browser, ask, here } = attach("hands");
    browser.input.mockRejectedValueOnce(new Error("what somebody typed"));
    await expect(
      ask({ kind: "text", text: "private", turn: 2 })
    ).resolves.toStrictEqual({ error: "broken", ok: false });
    await expect(
      ask({ kind: "scroll", down: 100, x: 0, y: 1, turn: 2, text: "private" })
    ).resolves.toStrictEqual({ ok: true, turn: 2 });
    expect(browser.input.mock.calls).toStrictEqual([
      [2, [{ kind: "text", text: "private" }]],
      [2, [{ kind: "scroll", down: 100, x: 0, y: 1 }]],
    ]);
    here.destroy();
  });

  it("distinguishes a refusal from an uncertain send", async () => {
    const { browser, ask, here } = attach("decision");
    browser.decide
      .mockRejectedValueOnce(new RefusalError("turn"))
      .mockResolvedValueOnce({ sent: [], unsure: ["2"] });
    await expect(ask({ ids: ["1"], turn: 1 })).resolves.toStrictEqual({
      error: "turn",
      ok: false,
    });
    await expect(ask({ ids: ["2"], turn: 2 })).resolves.toStrictEqual({
      ok: true,
      sent: [],
      turn: 2,
      unsure: ["2"],
    });
    here.destroy();
  });

  it("answers an unchanged screen without sending another picture", async () => {
    const { ask, here } = attach("screen");
    await expect(ask({ after: 4, turn: 7 })).resolves.toStrictEqual({
      ok: true,
      seq: 4,
      size: 0,
      turn: 7,
    });
    here.destroy();
  });

  it.each(["not json\n", "x".repeat(32_001)])(
    "closes a line it cannot read",
    async (data) => {
      const { here, done, there, browser } = attach("hands");
      here.write(data);
      await done;
      expect(there.destroyed).toBeTruthy();
      expect(browser.input).not.toHaveBeenCalled();
      here.destroy();
    }
  );
});
