import { describe, expect, it } from "vitest";

import type { ReplyTurn } from "../src/core/ai/service";
import { directedInput } from "../src/core/postgres/reply-directions";
import { AGENT_LIMITS } from "../src/shared/agents";

describe("building the context of a directed reply", () => {
  it("keeps all directions and the start of an oversized request without splitting Unicode", () => {
    const requestStart = "a".repeat(8999);
    const request: ReplyTurn = {
      files: [
        {
          data: Buffer.from("example"),
          kind: "pdf",
          mime: "application/pdf",
          name: "a.pdf",
        },
      ],
      role: "user",
      text: `${requestStart}🚀${"b".repeat(2500)}`,
    };
    const directions = ["b", "c", "d"].map((letter) => ({
      id: letter,
      text: letter.repeat(1000),
    }));
    const { input } = directedInput(
      [{ role: "assistant", text: "Earlier answer" }, request],
      directions,
      AGENT_LIMITS
    );

    expect(input).toStrictEqual([
      { ...request, text: requestStart },
      ...directions.map(({ text }) => ({ role: "user", text })),
    ]);
    expect(request.text).toContain("🚀");
  });

  it.each([
    { context: 6, contextMessages: 3, expected: "Latest" },
    { context: 40, contextMessages: 1, expected: "Latest" },
    { context: 3, contextMessages: 2, expected: "Lat" },
  ])(
    "prioritizes the latest direction within $context characters and $contextMessages turns",
    ({ context, contextMessages, expected }) => {
      const { input } = directedInput(
        [{ role: "user", text: "Request" }],
        [
          { id: "previous", text: "Previous" },
          { id: "latest", text: "Latest" },
        ],
        { ...AGENT_LIMITS, context, contextMessages }
      );

      expect(input).toStrictEqual([{ role: "user", text: expected }]);
    }
  );

  it.each([
    { context: 0, contextMessages: 3 },
    { context: 40, contextMessages: 0 },
  ])(
    "emits no turns with $context characters and $contextMessages available turns",
    (limit) => {
      expect(
        directedInput(
          [{ role: "user", text: "Request" }],
          [{ id: "latest", text: "Latest" }],
          { ...AGENT_LIMITS, ...limit }
        )
      ).toStrictEqual({ input: [], steerRule: "" });
    }
  );

  it("keeps the newest original turns in order when both history and directions fit", () => {
    const original: ReplyTurn[] = [
      { role: "user", text: "Earlier question" },
      { role: "assistant", text: "Reply" },
      { role: "user", text: "Request" },
    ];
    const { input } = directedInput(
      original,
      [{ id: "latest", text: "Latest" }],
      { ...AGENT_LIMITS, context: 18, contextMessages: 3 }
    );

    expect(input).toStrictEqual([
      ...original.slice(1),
      { role: "user", text: "Latest" },
    ]);
  });
});
