// What was changed on an agent's page and not saved yet
// (src/renderer/src/agent-edits.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEdits } from "../src/renderer/src/agent-edits";
import { toAgent } from "../src/shared/agents";
import type { Agent } from "../src/shared/types";

const KEY = "tucano-agent-edits";
const kept = new Map<string, string>();
Object.assign(globalThis, {
  // Someone is at the page.
  document: { visibilityState: "visible" },
  sessionStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    removeItem: (key: string) => kept.delete(key),
    setItem: (key: string, value: string) => kept.set(key, value),
  },
});

let you = "ana";
let agents: Agent[] = [];
const listeners = new Set<() => void>();
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    getState: () => ({ ...real.getState(), agents, you }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});
// The page hears that the agents are these.
const hears = (...now: Agent[]): void => {
  agents = now;
  for (const listener of listeners) {
    listener();
  }
};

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
  listeners.clear();
  page = await import("../src/renderer/src/agent-edits");
  const { setAgentAccess } =
    await import("../src/renderer/src/postgres-agents");
  setAgentAccess({ manage: true, service: "available" });
};

// One that reads the web and searches it.
const searches: Agent = { ...agent, web: true, webSearch: true };
const both: AgentEdits = { web: true, webSearch: true };
const gone: AgentEdits = { web: false, webSearch: false };
const change = (to: AgentEdits): void => {
  page.editAgent(agents[0]!, to);
};
const sendOff = (off: AgentEdits): AgentEdits => {
  agents = [searches];
  change(off);
  const sent = page.editsOf("a1");
  page.savingEdits("a1", sent);
  return sent;
};
const putBack = (): void => {
  change({ web: true });
};
// What this person had read, as the next save would say it.
const hadRead = (): unknown => page.wasOf(agents[0]!, page.editsOf("a1"));
// Sends the first change, and makes the second while that is on its way.
const sendThen = (
  from: Agent,
  first: AgentEdits,
  then: AgentEdits
): AgentEdits => {
  agents = [from];
  change(first);
  const sent = page.editsOf("a1");
  page.savingEdits("a1", sent);
  change(then);
  return sent;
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
      older.replace(/\}$/u, ',"known":{"a1":{"name":[],"role":""}}}')
    );
    await reload();
    expect(page.editsOf("a1")).toStrictEqual({ name: "Front", role: "Greets" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({});
  });

  // Someone else puts a field back as it was before this person's own save.
  it.each(["before", "after"])(
    "forgets what a field said once it hears of its save, %s a reload",
    async (when) => {
      agents = [agent];
      page.editAgent(agent, { name: "Front" });
      page.savingEdits("a1", page.editsOf("a1"));
      page.editAgent(agent, { name: "Front desk" });
      if (when === "before") {
        hears({ ...agent, name: "Front" });
        await reload();
      } else {
        await reload();
        agents = [{ ...agent, name: "Front" }];
        page.dropOthersEdits();
      }
      hears(agent);
      expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
        name: "Front",
      });
    }
  );

  it("keeps its own save as its own when it is undone before it is heard of", () => {
    agents = [agent];
    page.editAgent(agent, { name: "Front" });
    page.savingEdits("a1", page.editsOf("a1"));
    page.editAgent(agent, { name: "Desk" });
    page.savingEdits("a1", page.editsOf("a1"));
    hears({ ...agent, role: "Greets" });
    page.editAgent(agent, { name: "Front desk" });
    hears({ ...agent, name: "Front" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Front",
    });
  });

  it("writes in the tab only when there is less to know, and never after the sign-out", () => {
    agents = [agent];
    page.editAgent(agent, { name: "Front" });
    page.savingEdits("a1", page.editsOf("a1"));
    page.editAgent(agent, { name: "Front desk" });
    const wrote = vi.spyOn(sessionStorage, "setItem");
    hears({ ...agent, role: "Greets" });
    hears({ ...agent, role: "Sells" });
    expect(wrote).not.toHaveBeenCalled();
    hears({ ...agent, name: "Front" });
    hears({ ...agent, name: "Front", role: "Sells" });
    expect(wrote).toHaveBeenCalledOnce();
    page.forgetAgentEdits();
    hears(agent);
    expect(wrote).toHaveBeenCalledOnce();
    expect(kept.size).toBe(0);
    wrote.mockRestore();
  });

  it("knows its own save before the page hears of it", () => {
    agents = [agent];
    page.editAgent(agent, { name: "Front" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editsSaved({ ...agent, name: "Front" }, sent);
    page.editAgent(agent, { name: "Front desk" });
    hears({ ...agent, name: "Front" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Front",
    });
    // Heard: what the page shows is all there is to know.
    page.discardEdits("a1");
    hears({ ...agent });
    page.editAgent(agent, { name: "Welcome" });
    hears({ ...agent, name: "Front" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Desk",
    });
  });

  it("doesn't know someone else's field that came with its own save's answer", () => {
    agents = [agent];
    page.editAgent(agent, { name: "Front" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editsSaved({ ...agent, name: "Front", role: "Buys" }, sent);
    page.editAgent(agent, { role: "Sells" });
    hears({ ...agent, name: "Front", role: "Buys" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({ role: "" });
  });

  it("knows that the search went with the web it turned off", () => {
    agents = [searches];
    page.editAgent(searches, { web: false });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    page.editsSaved(agent, sent);
    page.editAgent(searches, { webSearch: false });
    hears(agent);
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      webSearch: false,
    });
  });

  // The server takes the search away with the web.
  describe("with the web put back before the answer", () => {
    it.each<[string, (sent: AgentEdits) => void]>([
      [
        "the answer comes before the page hears of it",
        (sent) => {
          putBack();
          page.editsSaved(agent, sent);
          hears(agent);
        },
      ],
      [
        "the page hears of it before the answer",
        (sent) => {
          putBack();
          hears(agent);
          expect(page.editsOf("a1")).toStrictEqual(both);
          page.editsSaved(agent, sent);
        },
      ],
      [
        "the web is put back between the two",
        (sent) => {
          hears(agent);
          expect(page.editsOf("a1")).toStrictEqual({ web: false });
          putBack();
          expect(page.editsOf("a1")).toStrictEqual(both);
          page.editsSaved(agent, sent);
        },
      ],
      [
        "the web is put back, turned off and put back once more",
        (sent) => {
          putBack();
          hears(agent);
          // As the page does it, with a search still to save.
          change(gone);
          expect(page.editsOf("a1")).toStrictEqual({ web: false });
          putBack();
          page.editsSaved(agent, sent);
        },
      ],
      [
        "the search is turned off and on again too",
        (sent) => {
          putBack();
          change({ webSearch: false });
          change({ webSearch: true });
          page.editsSaved(agent, sent);
          hears(agent);
        },
      ],
      [
        "a pick of the same save got no answer",
        (sent) => {
          putBack();
          page.editsUnanswered(searches, sent, { web: false });
          expect(page.editsOf("a1")).toStrictEqual(both);
          hears(agent);
        },
      ],
    ])("has the search to save again too, when %s", async (_when, goes) => {
      goes(sendOff({ web: false }));
      expect(page.editsOf("a1")).toStrictEqual(both);
      // Their own save took it, and no one else.
      expect(page.wasOf(agent, both)).toStrictEqual(gone);
      await reload();
      expect(page.editsOf("a1")).toStrictEqual(both);
    });

    it("has no search to save when the web stays off", () => {
      const sent = sendOff({ web: false });
      hears(agent);
      page.editsSaved(agent, sent);
      expect(page.editsOf("a1")).toStrictEqual({});
      // From now on the page shows it off as they turn the web on.
      putBack();
      hears({ ...agent });
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it("has no search to save when there was none", () => {
      const reads = { ...agent, web: true };
      agents = [reads];
      page.editAgent(reads, { web: false });
      const sent = page.editsOf("a1");
      page.savingEdits("a1", sent);
      putBack();
      hears(agent);
      page.editsSaved(agent, sent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it.each<[string, () => AgentEdits]>([
      ["in the same save", () => sendOff(gone)],
      [
        "before the page heard of it",
        () => {
          const sent = sendOff({ web: false });
          putBack();
          change({ webSearch: false });
          hears(agent);
          return sent;
        },
      ],
      [
        "once the page heard of it",
        () => {
          const sent = sendOff({ web: false });
          putBack();
          hears(agent);
          change({ webSearch: false });
          hears({ ...agent });
          return sent;
        },
      ],
      [
        "and the web off and on after that",
        () => {
          const sent = sendOff({ web: false });
          putBack();
          change({ webSearch: false });
          change({ web: false });
          return sent;
        },
      ],
    ])("leaves off a search they turned off %s", (_when, choose) => {
      const sent = choose();
      putBack();
      page.editsSaved(agent, sent);
      hears(agent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it("leaves off a search they had just saved off, which the page hadn't heard of", () => {
      const off = sendOff({ webSearch: false });
      page.editsSaved({ ...agent, web: true }, off);
      page.editAgent(searches, { web: false });
      const sent = page.editsOf("a1");
      page.savingEdits("a1", sent);
      putBack();
      page.editsSaved(agent, sent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it("leaves off a search they turned off in a save after the lost one", () => {
      const lost = sendOff({ web: false });
      page.editsUnanswered(searches, lost);
      putBack();
      change({ webSearch: false });
      const sent = page.editsOf("a1");
      expect(sent).toStrictEqual({ webSearch: false });
      page.savingEdits("a1", sent);
      page.editsSaved({ ...agent, web: true }, sent);
      // The lost one gets there after it.
      hears(agent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it("leaves off a search that went with a web they let stay off", () => {
      const lost = sendOff({ web: false });
      hears(agent);
      page.editsUnanswered(searches, lost);
      page.discardEdits("a1");
      putBack();
      page.savingEdits("a1", page.editsOf("a1"));
      change({ web: false });
      putBack();
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it("has nothing to save once it was all discarded", () => {
      const sent = sendOff({ web: false });
      putBack();
      hears(agent);
      page.discardEdits("a1");
      page.editsSaved(agent, sent);
      expect(page.editsOf("a1")).toStrictEqual({});
    });

    it("has nothing to save when the save was refused", () => {
      const sent = sendOff({ web: false });
      putBack();
      page.editsRefused(searches, sent);
      hears(agent);
      expect(page.editsOf("a1")).toStrictEqual({});
    });

    it("leaves off a search that someone else turned off", () => {
      const sent = sendOff({ web: false });
      putBack();
      hears({ ...agent, web: true });
      hears(agent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
      page.editsSaved(agent, sent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it("doesn't bring back a search that someone else turned off with the web, once it was refused", () => {
      const sent = sendOff({ web: false });
      putBack();
      hears(agent);
      expect(page.editsOf("a1")).toStrictEqual(both);
      page.editsRefused(searches, sent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
    });

    it("keeps a search they turned on themselves when the save was refused", () => {
      const reads = { ...agent, web: true };
      agents = [reads];
      change({ web: false });
      const sent = page.editsOf("a1");
      page.savingEdits("a1", sent);
      putBack();
      change({ webSearch: true });
      page.editsRefused(reads, sent);
      expect(page.editsOf("a1")).toStrictEqual({ webSearch: true });
    });

    it("has the search to save once the page hears, while the web is saved again, that a lost save took it", () => {
      const lost = sendOff({ web: false });
      putBack();
      page.editsUnanswered(searches, lost);
      const again = page.editsOf("a1");
      expect(again).toStrictEqual({ web: true });
      page.savingEdits("a1", again);
      hears(agent);
      // The server refuses it at first, and takes it over what the page heard.
      page.editsSaved({ ...agent, web: true }, again);
      hears({ ...agent, web: true });
      expect(page.editsOf("a1")).toStrictEqual({ webSearch: true });
    });

    it("has the search to save when a lost save that took it is sent again", () => {
      const lost = sendOff({ web: false });
      hears(agent);
      page.editsUnanswered(searches, lost);
      const again = page.editsOf("a1");
      expect(again).toStrictEqual({ web: false });
      page.savingEdits("a1", again);
      putBack();
      page.editsRefused(agent, again);
      expect(page.editsOf("a1")).toStrictEqual(both);
    });

    it("knows no search of its own in a save that was refused", () => {
      const sent = sendOff({ web: false });
      putBack();
      change({ webSearch: false });
      page.editsRefused(searches, sent);
      expect(page.editsOf("a1")).toStrictEqual({ webSearch: false });
      // Someone else's, so the page and the server ask before it goes over.
      hears({ ...agent, web: true });
      change({ webSearch: true });
      expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
        webSearch: true,
      });
    });
  });

  // Until the answer, nobody can tell whether the save wrote it or someone else
  // chose the same.
  describe("with what it sent on the page before the answer", () => {
    const reads: Agent = { ...agent, web: true };

    it.each<
      [string, Agent, AgentEdits, Partial<Agent>, AgentEdits, AgentEdits]
    >([
      [
        "a switch",
        reads,
        { web: false },
        { web: false },
        { web: true },
        { web: true },
      ],
      [
        "a text",
        agent,
        { role: "Sells" },
        { role: "Sells" },
        { role: "Sells more" },
        { role: "" },
      ],
      [
        "a search",
        searches,
        { webSearch: false },
        { webSearch: undefined },
        { webSearch: true },
        { webSearch: true },
      ],
    ])(
      "knows %s for someone else's once the save is refused, through a reload",
      async (_what, from, first, theirs, then, read) => {
        const sent = sendThen(from, { ...first, name: "Front" }, then);
        hears({ ...from, ...theirs, name: "Help" });
        // And anything else that it hears meanwhile.
        hears({ ...agents[0]!, instructions: "Be brief" });
        page.editsRefused(from, sent);
        expect(page.editsOf("a1")).toStrictEqual({ ...then, name: "Front" });
        expect(hadRead()).toStrictEqual({ ...read, name: "Desk" });
        await reload();
        page.dropOthersEdits();
        expect(hadRead()).toStrictEqual({ ...read, name: "Desk" });
      }
    );

    // The page takes it for its own, or its own save would show as someone else's.
    it.each<[string, (sent: AgentEdits) => Promise<void> | void]>([
      [
        "was saved",
        (sent) => {
          page.editsSaved(agent, sent);
        },
      ],
      [
        "got no answer",
        (sent) => {
          page.editsUnanswered(reads, sent);
        },
      ],
      [
        "stopped halfway",
        (sent) => {
          page.editsRefused(reads, sent, true);
        },
      ],
      [
        "was on its way as the page reloaded",
        async () => {
          await reload();
          page.dropOthersEdits();
        },
      ],
    ])("knows it for its own when the save %s", async (_what, ends) => {
      const sent = sendThen(reads, { web: false }, { web: true });
      hears(agent);
      await ends(sent);
      expect(page.editsOf("a1")).toStrictEqual({ web: true });
      expect(hadRead()).toStrictEqual({ web: false });
    });

    // Someone else puts it back as it was before, and that is theirs too.
    it.each<[string, (sent: AgentEdits) => void]>([
      ["before the answer", () => {}],
      [
        "once it was saved",
        (sent) => {
          page.editsSaved({ ...agent, role: "Sells" }, sent);
        },
      ],
      [
        "once it got no answer",
        (sent) => {
          page.editsUnanswered(agent, sent);
        },
      ],
      [
        "once it stopped halfway",
        (sent) => {
          page.editsRefused(agent, sent, true);
        },
      ],
    ])("knows it was undone by someone else, %s", (_when, ends) => {
      const sent = sendThen(agent, { role: "Sells" }, { role: "Sells more" });
      hears({ ...agent, role: "Sells" });
      hears({ ...agent });
      ends(sent);
      expect(hadRead()).toStrictEqual({ role: "Sells" });
    });

    it("knows what was there before a refused save, once it is there again", () => {
      const sent = sendThen(agent, { role: "Sells" }, { role: "Sells more" });
      hears({ ...agent, role: "Sells" });
      hears({ ...agent });
      page.editsRefused(agent, sent);
      expect(hadRead()).toStrictEqual({ role: "" });
    });

    it("knows what an earlier save wrote, when the next one is refused", () => {
      const lost = sendThen(agent, { role: "Sells" }, { role: "Counts" });
      page.editsUnanswered(agent, lost);
      const sent = page.editsOf("a1");
      page.savingEdits("a1", sent);
      change({ role: "Sells more" });
      hears({ ...agent, role: "Sells" });
      hears({ ...agent, role: "Counts" });
      page.editsRefused(agent, sent);
      expect(hadRead()).toStrictEqual({ role: "Sells" });
    });

    it.each([
      ["something else", "Counts"],
      ["the same again", "Sells"],
    ])(
      "knows that an earlier save was undone, once the next one, with %s, is refused",
      (_what, next) => {
        const lost = sendThen(agent, { role: "Sells" }, { role: next });
        page.editsUnanswered(agent, lost);
        const sent = page.editsOf("a1");
        page.savingEdits("a1", sent);
        change({ role: "Sells more" });
        hears({ ...agent, role: "Sells" });
        page.editsRefused(agent, sent);
        hears({ ...agent });
        expect(hadRead()).toStrictEqual({ role: "Sells" });
      }
    );

    it("knows for its own the search that an earlier save took, once the next one is refused", () => {
      const lost = sendOff({ web: false });
      hears(agent);
      page.editsUnanswered(searches, lost);
      const sent = page.editsOf("a1");
      page.savingEdits("a1", sent);
      putBack();
      hears({ ...agent, instructions: "Be brief" });
      page.editsRefused(agent, sent);
      expect(page.editsOf("a1")).toStrictEqual(both);
      expect(hadRead()).toStrictEqual(gone);
    });

    // The search goes with the web, and comes back to save with it.
    it("knows the web for someone else's with a search that went with it", () => {
      const sent = sendThen(
        searches,
        { name: "Front", web: false },
        { web: true }
      );
      hears({ ...agent, name: "Help" });
      hears({ ...agent, instructions: "Be brief", name: "Help" });
      page.editsRefused(searches, sent);
      expect(page.editsOf("a1")).toStrictEqual({ name: "Front", web: true });
      expect(hadRead()).toStrictEqual({ name: "Desk", web: true });
    });

    it.each<[string, () => void]>([
      [
        "left off as they turned the web on again",
        () => {
          hears({ ...agent, name: "Help" });
        },
      ],
      [
        "turned off, after this person chose it again",
        () => {
          change({ webSearch: false });
          change({ webSearch: true });
        },
      ],
    ])("knows for someone else's a search that they %s", (_what, before) => {
      const sent = sendThen(
        searches,
        { name: "Front", web: false },
        { web: true }
      );
      before();
      hears({ ...agent, name: "Help", web: true });
      page.editsRefused(searches, sent);
      expect(page.editsOf("a1")).toStrictEqual({
        name: "Front",
        webSearch: true,
      });
      expect(hadRead()).toStrictEqual({ name: "Desk", webSearch: true });
    });

    it("knows only what they were shown, once they went over it", () => {
      const sent = sendThen(agent, { role: "Sells" }, { role: "Sells more" });
      hears({ ...agent, role: "Sells" });
      hears({ ...agent, role: "Buys" });
      page.goOver("a1", [{ field: "role", now: "Buys" }]);
      page.editsRefused(agent, sent);
      hears({ ...agent });
      expect(hadRead()).toStrictEqual({ role: "Buys" });
    });
  });

  it("knows no save of its own that someone went over before the answer", () => {
    agents = [agent];
    page.editAgent(agent, { name: "Front" });
    const sent = page.editsOf("a1");
    page.savingEdits("a1", sent);
    const till = { ...agent, name: "Till" };
    hears(till);
    page.editsSaved({ ...agent, name: "Front" }, sent);
    page.editAgent(till, { name: "Front desk" });
    hears({ ...agent, name: "Front" });
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({
      name: "Till",
    });
  });

  it("gives back each value it read, on today's lists or not", async () => {
    const old: Agent = {
      ...agent,
      ai: { model: "gone-1", provider: "openai" },
    };
    Reflect.set(old, "color", "beige");
    page.editAgent(old, {
      ai: { model: "claude-sonnet-5-6", provider: "anthropic" },
      effort: "high",
      look: { ...page.fieldsOf(agent).look, color: "teal" },
    });
    const was = page.wasOf(old, page.editsOf("a1"));
    expect(was).toMatchObject({
      ai: { model: "gone-1", provider: "openai" },
      effort: "low",
      look: { color: "beige" },
    });
    await reload();
    expect(JSON.stringify(page.wasOf(agent, page.editsOf("a1")))).toBe(
      JSON.stringify(was)
    );
    // The default is a value too.
    page.discardEdits("a1");
    page.editAgent(agent, {
      ai: { model: "claude-sonnet-5-6", provider: "anthropic" },
    });
    await reload();
    expect(page.wasOf(agent, page.editsOf("a1"))).toStrictEqual({ ai: null });
  });
});
