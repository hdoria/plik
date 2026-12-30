import { describe, expect, it } from "vitest";

import { followWork, stagesOf } from "../src/core/postgres/reply-work";
import type { AgentReplyView, ReplyStage } from "../src/shared/agents";

const reply = (id: string, finishedAt?: number): AgentReplyView => ({
  agentId: id,
  conversationId: "here",
  createdAt: 0,
  id,
  requestId: "ask",
  status: finishedAt === undefined ? "running" : "done",
  ...(finishedAt === undefined ? {} : { finishedAt }),
});

const show = (stages: ReplyStage[], end?: number) => {
  const r = reply("a", end);
  followWork([r], new Map([["a", stages]]));
  return r.work?.showAt;
};

describe("the Tucano work thresholds on PostgreSQL", () => {
  const stage: ReplyStage = { at: 2000, kinds: ["computer"] };
  const second: ReplyStage = { at: 5000, kinds: ["file"] };

  it("keeps only known categories and time from storage", () => {
    expect(
      stagesOf([
        null,
        {},
        { at: "123", kinds: ["wiki"] },
        {
          at: 2000,
          kinds: ["computer", "arbitrary", 123],
          script: "secret",
          stdout: "42",
          stderr: "warning",
        },
      ])
    ).toStrictEqual([stage]);
  });

  it("joins adjacent rounds of the same kind but keeps a later return", () => {
    const again = { ...stage, at: 9000 };
    expect(
      stagesOf([stage, { ...stage, at: 3000 }, second, again])
    ).toStrictEqual([stage, second, again]);
  });

  it("the second distinct stage takes a minute, one alone takes two", () => {
    expect(show([], 119_999)).toBeUndefined();
    expect(show([], 120_000)).toBe(120_000);
    expect(show([stage, stage], 60_000)).toBeUndefined();
    expect(show([stage, second], 59_999)).toBeUndefined();
    expect(show([stage, second], 60_000)).toBe(60_000);
    expect(show([stage, second])).toBe(60_000);
    expect(show([])).toBe(120_000);
  });

  it("counts only visible agents on the same request", () => {
    const a = reply("a", 200);
    const b = reply("b");
    const hidden = reply("hidden");
    const other = { ...reply("other", 200), requestId: "later" };
    followWork(
      [a, b, hidden, other],
      new Map([
        ["a", []],
        ["b", []],
        ["other", []],
      ])
    );
    expect([a, b, hidden, other].map((r) => r.work?.showAt)).toStrictEqual([
      0,
      0,
      undefined,
      undefined,
    ]);
  });
});
