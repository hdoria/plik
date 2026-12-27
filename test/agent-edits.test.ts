// What was changed on an agent's page and not saved yet
// (src/renderer/src/agent-edits.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEdits } from "../src/renderer/src/agent-edits";
import { toAgent } from "../src/shared/agents";
import type { Agent } from "../src/shared/types";

const KEY = "tucano-agent-edits";
const kept = new Map<string, string>();
Object.assign(globalThis, {
  sessionStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    removeItem: (key: string) => kept.delete(key),
    setItem: (key: string, value: string) => kept.set(key, value),
  },
});

let you = "ana";
let agents: Agent[] = [];
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return { ...real, getState: () => ({ ...real.getState(), agents, you }) };
});

const agent: Agent = toAgent(
  {
    createdAt: 1,
    handle: "desk",
    id: "a1",
    instructions: "Be kind",
    look: { color: "rose" },
    name: "Desk",
    role: "",
    updatedAt: 1,
    wiki: "none",
  },
  true
);

type Edits = typeof import("../src/renderer/src/agent-edits");
let page: Edits;
// The same tab after a reload: only its storage is left.
const reload = async (): Promise<void> => {
  vi.resetModules();
  page = await import("../src/renderer/src/agent-edits");
};

describe("what is not saved on an agent's page", () => {
  beforeEach(async () => {
    kept.clear();
    you = "ana";
    agents = [];
    await reload();
  });

  it("holds only what differs from the server", () => {
    page.editAgent(agent, { instructions: "Be brief" });
    page.editAgent(agent, { ai: null, effort: "low", name: "Desk" });
    expect(page.editsOf("a1")).toStrictEqual({ instructions: "Be brief" });
    page.editAgent(agent, { instructions: "Be kind" });
    expect(page.editsOf("a1")).toStrictEqual({});
    expect(kept.size).toBe(0);
  });

  it("lasts through a reload, whole", async () => {
    const edits: AgentEdits = {
      ai: { model: "claude-sonnet-5-6", provider: "anthropic" },
      "channel:c1": true,
      effort: "high",
      handle: "front",
      instructions: "Be brief",
      look: { ...page.fieldsOf(agent).look, color: "teal" },
      name: "Front",
      role: "Greets",
      "service:s1": "none",
      "service:s2": "write",
      "skill:k1": false,
      webSearch: true,
      wiki: "read",
    };
    page.editAgent(agent, edits);
    await reload();
    expect(page.editsOf("a1")).toStrictEqual(edits);
  });

  it("leaves nothing in the tab for the next person who signs in", async () => {
    page.editAgent(agent, { instructions: "Ana's words" });
    await reload();
    page.dropOthersEdits();
    expect(kept.size).toBe(1);
    you = "";
    await reload();
    page.dropOthersEdits();
    expect(kept.size).toBe(1);
    you = "bia";
    page.dropOthersEdits();
    expect(kept.size).toBe(0);
  });

  it("belongs to the account that typed it", () => {
    page.editAgent(agent, { instructions: "Ana's words" });
    you = "bia";
    expect(page.editsOf("a1")).toStrictEqual({});
    page.editAgent(agent, { role: "Bia's" });
    you = "ana";
    expect(page.editsOf("a1")).toStrictEqual({});
  });

  it("keeps what was typed while a save was on its way", () => {
    page.editAgent(agent, { instructions: "Be brief", name: "Front" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editAgent(agent, { instructions: "Be brief and kind" });
    page.editsSaved(
      { ...agent, instructions: "Be brief", name: "Front" },
      sent
    );
    expect(page.editsOf("a1")).toStrictEqual({
      instructions: "Be brief and kind",
    });
  });

  it("keeps a field put back while a save is about to change it", () => {
    page.editAgent(agent, { wiki: "read" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editAgent(agent, { wiki: "none" });
    page.editsSaved({ ...agent, wiki: "read" }, sent);
    expect(page.editsOf("a1")).toStrictEqual({ wiki: "none" });
    page.editAgent({ ...agent, wiki: "read" }, { wiki: "read" });
    expect(page.editsOf("a1")).toStrictEqual({});
  });

  it("holds nothing the server wrote its own way", () => {
    page.editAgent(agent, { handle: "", name: "Desk ", role: "Greets" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editAgent(agent, { handle: "desk", name: "Desk" });
    page.editsSaved({ ...agent, role: "Greets" }, sent);
    expect(page.editsOf("a1")).toStrictEqual({});
  });

  it("goes back to what the server has now when a save is refused", () => {
    page.editAgent(agent, { name: "Front", role: "Greets", wiki: "read" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editAgent(agent, { role: "", wiki: "none" });
    // Another manager wrote the role meanwhile.
    agents = [{ ...agent, role: "Sells" }];
    page.editsRefused(agent, sent);
    expect(page.editsOf("a1")).toStrictEqual({ name: "Front", role: "" });
  });

  it("keeps every edit when no answer says whether they were saved", () => {
    page.editAgent(agent, { wiki: "read" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editAgent(agent, { wiki: "none" });
    page.editsUnanswered(agent, sent);
    expect(page.editsOf("a1")).toStrictEqual({ wiki: "none" });
  });

  it("leaves the next person's edits alone when an earlier answer comes", () => {
    page.editAgent(agent, { name: "Front" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    you = "bia";
    page.editAgent(agent, { name: "Front" });
    page.editsSaved({ ...agent, name: "Front" }, sent);
    expect(page.editsOf("a1")).toStrictEqual({ name: "Front" });
  });

  it("goes when this device is signed out, with what is typed after", () => {
    page.editAgent(agent, { instructions: "Be brief" });
    expect(kept.get(KEY)).toContain("Be brief");
    page.forgetAgentEdits();
    expect(kept.size).toBe(0);
    expect(page.editsOf("a1")).toStrictEqual({});
    // The page still goes for a moment after it hears, and the fields are open.
    page.editAgent(agent, { instructions: "Be brief and kind" });
    expect(kept.size).toBe(0);
    expect(page.editsOf("a1")).toStrictEqual({});
  });

  it.each<[string, (sent: AgentEdits) => void]>([
    [
      "saved",
      (sent) => {
        page.editsSaved({ ...agent, name: "Front" }, sent);
      },
    ],
    [
      "refused",
      (sent) => {
        page.editsRefused(agent, sent);
      },
    ],
    [
      "unanswered",
      (sent) => {
        page.editsUnanswered(agent, sent);
      },
    ],
  ])(
    "is not brought back by a save that ends %s after the sign-out",
    (_end, answer) => {
      page.editAgent(agent, { name: "Front" });
      const sent = page.editsOf("a1");
      page.savingEdits("a1", sent);
      page.editAgent(agent, { instructions: "Be brief" });
      page.forgetAgentEdits();
      answer(sent);
      expect(kept.size).toBe(0);
      expect(page.editsOf("a1")).toStrictEqual({});
    }
  );

  it("is kept again once they sign in again in the same tab", async () => {
    page.editAgent(agent, { name: "Front" });
    page.forgetAgentEdits();
    await reload();
    expect(page.editsOf("a1")).toStrictEqual({});
    page.editAgent(agent, { name: "Welcome" });
    await reload();
    expect(page.editsOf("a1")).toStrictEqual({ name: "Welcome" });
  });

  // What throws here would stop the rest of the sign-out (signed-out.ts).
  it("lets the sign-out go on when storage is off", () => {
    page.editAgent(agent, { name: "Front" });
    const off = vi
      .spyOn(sessionStorage, "removeItem")
      .mockImplementation(() => {
        throw new DOMException("Storage is off", "SecurityError");
      });
    expect(page.forgetAgentEdits).not.toThrow();
    expect(off).toHaveBeenCalledOnce();
    off.mockRestore();
    expect(page.editsOf("a1")).toStrictEqual({});
  });

  it("drops what another version of the page wrote and this one can't read", async () => {
    page.editAgent(agent, { name: "Front" });
    const written = kept.get(KEY) ?? "";
    kept.set(
      KEY,
      written.replace(
        '{"name":"Front"}',
        '{"channel:c1":"on","effort":"extreme","look":"blue","name":3,"role":"Ok","service:s1":true,"service:s2":"everything","skill:k1":null,"skill:k2":"read","webSearch":"on"}'
      )
    );
    await reload();
    expect(page.editsOf("a1")).toStrictEqual({ role: "Ok" });
    kept.set(KEY, "{");
    await reload();
    expect(page.editsOf("a1")).toStrictEqual({});
  });

  it("knows what each field said when this person began, through a reload", async () => {
    page.editAgent(agent, { "channel:c1": true, name: "Front" });
    page.editAgent(agent, { name: "Front desk", role: "Greets" });
    agents = [{ ...agent, name: "Till" }];
    await reload();
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Desk",
      role: "",
    });
    expect(page.wasOf(agent, { role: "Greets" })).toStrictEqual({ role: "" });
  });

  it("knows the new value once this person goes over it", () => {
    page.editAgent(agent, { name: "Front" });
    agents = [{ ...agent, name: "Till" }];
    page.goOver("a1", [{ field: "name", now: "Till" }]);
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Till",
    });
  });

  // The page reloads by itself when its line comes back.
  it("knows a value it sent as its own, though the answer never came", async () => {
    page.editAgent(agent, { name: "Front" });
    page.savingEdits("a1", page.editsOf("a1"));
    await reload();
    page.editAgent(agent, { name: "Front desk" });
    agents = [{ ...agent, name: "Front" }];
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Front",
    });
    agents = [agent];
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Desk",
    });
  });

  it.each([
    ["refused was never written", false, "Desk"],
    ["stopped halfway may have been", true, "Front"],
  ])("knows that a save %s", (_what, stopped, was) => {
    page.editAgent(agent, { name: "Front" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editsRefused(agent, sent, stopped);
    // Someone else wrote the same, or it is this person's own.
    agents = [{ ...agent, name: "Front" }];
    page.editAgent(agent, { name: "Front desk" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({ name: was });
  });

  it("says what it knew of the search that goes with the web", () => {
    const searches: Agent = { ...agent, web: true, webSearch: true };
    page.editAgent(searches, { web: false });
    expect(page.wasOf(searches, page.editsOf("a1"))).toStrictEqual({
      web: true,
      webSearch: true,
    });
  });

  it("claims to know nothing of edits another version of the page left", async () => {
    page.editAgent(agent, { name: "Front", role: "Greets" });
    const whole = kept.get(KEY) ?? "";
    const older = whole.replace(/,"known":.*/u, "}");
    expect(whole).toContain('"known":{"a1":{"name":["Desk"],"role":[""]}}');
    kept.set(KEY, older);
    await reload();
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({});
    kept.set(
      KEY,
      older.replace(/\}$/u, ',"known":{"a1":{"name":[3],"role":""}}}')
    );
    await reload();
    expect(page.editsOf("a1")).toStrictEqual({ name: "Front", role: "Greets" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({});
  });
});
