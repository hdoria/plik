// The server says that a message calls agents the person didn't choose (src/shared/agent-files.ts): this page is behind
// on who answers by which name. It reads that again, once, so the option names who would get the files now.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setAgentAccess } from "../src/renderer/src/postgres-agents";
import { setServed } from "../src/renderer/src/served";
import { FILES_OTHER_AGENTS } from "../src/shared/agent-files";
import { toAgent } from "../src/shared/agents";
import type { Agent } from "../src/shared/types";

const agent = (id: string, handle: string): Agent =>
  toAgent(
    {
      createdAt: 1,
      handle,
      id,
      instructions: "",
      name: id,
      updatedAt: 1,
      wiki: "none",
    },
    false
  );
const channel = (id: string, members: string[]): object => ({
  id,
  kind: "channel",
  members,
  name: id,
});
const ana = { about: "", id: "ana", name: "Ana", role: "member" };

// The server, behind the page's own line.
interface Asked {
  id: number;
  method: string;
}
const core: { asked: string[]; opening: object; says: object } = {
  asked: [],
  opening: {},
  says: {},
};
const port = {
  onmessage: (_message: { data: object }): void => {
    // The page puts its own here.
  },
  postMessage: ({ id, method }: Asked): void => {
    core.asked.push(method);
    const said =
      method === "snapshot" ? { result: core.opening } : { ...core.says };
    queueMicrotask(() => {
      port.onmessage({ data: { id, ...said } });
    });
  },
};
const listeners = new Map<string, (event: object) => void>();
const page = {
  addEventListener: (type: string, hear: (event: object) => void): void => {
    listeners.set(type, hear);
  },
  removeEventListener: (type: string): void => {
    listeners.delete(type);
  },
  tucano: {
    connect: (): void => {
      listeners.get("message")?.({
        data: "core:port",
        ports: [port],
        source: page,
      });
    },
    onNavigate: vi.fn<() => void>(),
    viewing: vi.fn<() => void>(),
  },
};
Object.assign(globalThis, { window: page });
const store = await import("../src/renderer/src/store");

const opening = (more: object): object => ({
  agents: [agent("lia", "lia"), agent("rex", "rex")],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [channel("room", ["lia"]), channel("lost", [])],
  memories: [],
  messages: [],
  people: [ana],
  routines: [],
  settings: {
    language: "en",
    onboarding: { done: true },
    theme: "system",
  },
  skills: [],
  you: "ana",
  ...more,
});
const send = async (): Promise<boolean> =>
  await store.sendMessage(
    "room",
    "@lia look",
    [],
    undefined,
    [],
    undefined,
    undefined,
    "id",
    { any: false, refused: () => true, there: [], to: ["lia"] }
  );

core.opening = opening({});
await store.start();

describe("a message refused for calling other agents", () => {
  beforeEach(() => {
    setServed({
      postgres: { methods: ["snapshot", "sendMessage"] },
    });
    setAgentAccess({ manage: false, service: "available" });
    core.asked = [];
  });

  it("has the page read who answers again, once, and what it lost goes", async () => {
    core.says = { code: FILES_OTHER_AGENTS, error: "It calls others." };
    core.opening = opening({
      agents: [agent("lia", "old"), agent("rex", "lia"), agent("eva", "eva")],
      conversations: [channel("room", ["rex"])],
      people: [ana, { ...ana, id: "bia", name: "Bia" }],
    });
    await expect(send()).resolves.toBeFalsy();
    await vi.waitFor(() => {
      expect(store.getState().people).toHaveLength(2);
    });
    const { agents, conversations } = store.getState();
    expect(agents.map(({ handle, id }) => [id, handle])).toStrictEqual([
      ["lia", "old"],
      ["rex", "lia"],
      ["eva", "eva"],
    ]);
    expect(conversations).toMatchObject([{ id: "room", members: ["rex"] }]);
    expect(core.asked.filter((method) => method === "snapshot")).toHaveLength(
      1
    );
  });

  it("reads nothing again for another refusal, or for an answer that never came", async () => {
    for (const says of [
      { code: "conflict", error: "No." },
      { error: "Lost", transport: 504 },
    ]) {
      core.says = says;
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await expect(send()).resolves.toBeFalsy();
    }
    expect(core.asked).toStrictEqual(["sendMessage", "sendMessage"]);
  });
});
