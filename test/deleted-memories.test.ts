import { describe, expect, it } from "vitest";

import { deletedAfter } from "../src/renderer/src/deleted-memories";
import type { AgentMemoryList } from "../src/shared/agent-memories";

const list = (more: boolean, ...ids: string[]): AgentMemoryList => ({
  memories: ids.map((id) => ({
    agentId: "lia",
    canEdit: true,
    conversationId: "dm",
    id,
    keptAt: 1,
    keptBy: "ana",
    text: `words of ${id}`,
    used: true,
  })),
  more,
});

describe("the memories open that the server has no more", () => {
  it("are those a whole list lacks", () => {
    expect(deletedAfter(list(false, "m2"), [], ["m1", "m2"])).toStrictEqual([
      "m1",
    ]);
  });

  it("are none that may only be past the end of a list cut short", () => {
    expect(deletedAfter(list(true, "m2"), [], ["m1", "m2"])).toStrictEqual([]);
  });

  it("stay so through a list cut short, each of them, until one has them", () => {
    const both = ["m1", "m2"];
    expect(deletedAfter(list(true, "m3"), both, both)).toStrictEqual(both);
    expect(deletedAfter(list(true, "m2"), both, both)).toStrictEqual(["m1"]);
    expect(deletedAfter(list(false, "m1", "m2"), both, both)).toStrictEqual([]);
  });

  it("are each there once, when a whole list lacks one known to be deleted", () => {
    expect(deletedAfter(list(false), ["m1"], ["m1"])).toStrictEqual(["m1"]);
  });
});
