// When the server sends a page its first answer, and when it doesn't
// (src/server/first-answers.ts): never one read before its person's access
// changed, taken back at once when it changes later, a few at a time, and
// never in the way of the state.
import { describe, expect, it } from "vitest";

import { firstAnswers, firstAsked } from "../src/server/first-answers";
import { Gate } from "./helpers/gate";

const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
};

const server = () => {
  const reads: { gate: Gate; open: string; who: string }[] = [];
  const failures: unknown[] = [];
  let full = false;
  let fails: Error | undefined;
  const ask = firstAnswers({
    failed: (error) => {
      failures.push(error);
    },
    full: () => full,
    read: async ({ id }, open) => {
      const read = { gate: new Gate(), open, who: id };
      const n = reads.push(read);
      await read.gate.passed();
      if (fails !== undefined) {
        throw fails;
      }
      return `read ${n}`;
    },
  });
  return {
    fails: (error: Error) => {
      fails = error;
    },
    failures,
    fills: () => {
      full = true;
    },
    page: (who: string, open = "") => {
      const sent: unknown[] = [];
      let access = 0;
      let over = false;
      const first = ask(
        {
          access: () => access,
          over: () => over,
          person: { id: who },
          send: (answer) => {
            sent.push(answer);
          },
        },
        open
      );
      return {
        ends: () => {
          over = true;
        },
        moves: () => {
          access += 1;
          first.moved();
        },
        sent,
        stateGoes: () => {
          first.stop();
        },
      };
    },
    reads,
    // The n-th read ends, and what that causes is done.
    ends: async (n: number) => {
      reads[n - 1]?.gate.open();
      await settle();
    },
  };
};

describe("the first answer of a line", () => {
  it("is read once for the person and the conversation asked for, and sent", async () => {
    const s = server();
    const page = s.page("ana", "geral");
    await settle();
    await s.ends(1);
    expect(s.reads).toMatchObject([{ open: "geral", who: "ana" }]);
    expect(page.sent).toStrictEqual(["read 1"]);
  });

  it("is not sent when access changed while it was read: it is read again", async () => {
    const s = server();
    const page = s.page("ana");
    await settle();
    page.moves();
    await s.ends(1);
    expect(page.sent).toStrictEqual([]);
    await s.ends(2);
    expect(page.sent).toStrictEqual(["read 2"]);
  });

  it("is taken back the moment access changes, before anything is read, and read again", async () => {
    const s = server();
    const page = s.page("ana");
    await settle();
    await s.ends(1);
    page.moves();
    expect(page.sent).toStrictEqual(["read 1", null]);
    await settle();
    await s.ends(2);
    expect(page.sent).toStrictEqual(["read 1", null, "read 2"]);
  });

  it("is read no more than three times for one line, and stays taken back then", async () => {
    const s = server();
    const page = s.page("ana");
    for (const n of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one change after another
      await settle();
      // oxlint-disable-next-line no-await-in-loop -- as above
      await s.ends(n);
      page.moves();
    }
    await settle();
    expect(s.reads).toHaveLength(3);
    expect(page.sent).toStrictEqual([
      "read 1",
      null,
      "read 2",
      null,
      "read 3",
      null,
    ]);
  });

  it("is not read, nor sent, once the state went out; what was sent can still be taken back", async () => {
    const s = server();
    const late = s.page("ana");
    const waits = s.page("ana");
    const early = s.page("bia");
    await settle();
    await s.ends(2);
    expect(early.sent).toStrictEqual(["read 2"]);
    for (const page of [late, waits, early]) {
      page.stateGoes();
    }
    await s.ends(1);
    early.moves();
    late.moves();
    await settle();
    expect(late.sent).toStrictEqual([]);
    expect(waits.sent).toStrictEqual([]);
    expect(early.sent).toStrictEqual(["read 2", null]);
    expect(s.reads).toHaveLength(2);
  });

  it("says nothing down a line that ended, or whose device was signed out", async () => {
    const s = server();
    const page = s.page("ana");
    const other = s.page("bia");
    await settle();
    await s.ends(2);
    page.ends();
    other.ends();
    await s.ends(1);
    other.moves();
    await settle();
    expect(page.sent).toStrictEqual([]);
    expect(other.sent).toStrictEqual(["read 2"]);
    expect(s.reads).toHaveLength(2);
  });

  it("is read for two people at a time, and for each of them one at a time", async () => {
    const s = server();
    for (const who of ["ana", "ana", "bia", "caio"]) {
      s.page(who);
    }
    await settle();
    expect(s.reads.map((r) => r.who)).toStrictEqual(["ana", "bia"]);
    await s.ends(1);
    expect(s.reads.map((r) => r.who)).toStrictEqual(["ana", "bia", "caio"]);
    await s.ends(2);
    expect(s.reads.map((r) => r.who)).toStrictEqual([
      "ana",
      "bia",
      "caio",
      "ana",
    ]);
  });

  it("is not read while the server holds too much to send", async () => {
    const s = server();
    s.fills();
    const page = s.page("ana");
    await settle();
    expect(s.reads).toStrictEqual([]);
    expect(page.sent).toStrictEqual([]);
  });

  it("that fails says nothing to the page, is told once to the server, and lets the next one in", async () => {
    const s = server();
    const error = new Error("the database went");
    s.fails(error);
    const page = s.page("ana");
    const next = s.page("ana");
    await settle();
    await s.ends(1);
    page.moves();
    await settle();
    expect(page.sent).toStrictEqual([]);
    expect(s.failures).toStrictEqual([error]);
    expect(s.reads).toHaveLength(2);
    expect(next.sent).toStrictEqual([]);
  });
});

describe("what a line asks for", () => {
  it.each([
    ["no first answer", "/events", undefined],
    ["the list alone", "/events?first=", ""],
    ["a conversation", "/events?first=a%2Fb", "a/b"],
    ["the first of two", "/events?first=a&first=b", "a"],
    ["an id longer than any", `/events?first=${"a".repeat(201)}`, ""],
  ])("is %s", (_what, address, asked) => {
    expect(firstAsked(new URL(address, "http://127.0.0.1"))).toBe(asked);
  });
});
