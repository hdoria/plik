// What a routine's run didn't get of what it looked up, round by round
// (src/core/postgres/routine-quiet.ts), and so whether it may end with nothing
// new. With no database and no network: each output is as the server writes it.
import { describe, expect, it } from "vitest";

import type { Ask, Lookup } from "../src/core/postgres/reply-lookups";
import { isQuiet, noteRound, wentIn } from "../src/core/postgres/routine-quiet";
import type { Missed } from "../src/core/postgres/routine-quiet";
import { readCall } from "../src/shared/agent-knowledge-tools";
import { noNewsPhrase } from "../src/shared/routine-news";

type Looked = [ask: Ask, output: unknown];

// Whether a run that looked these up, one round each, ends without a message.
const quietAfter = (...looked: Looked[]): boolean => {
  const missed: Missed = new Map();
  for (const [ask, output] of looked) {
    const lookup: Lookup = { ask, callId: "call_1" };
    noteRound(missed, { items: [], lookups: [lookup] }, [
      JSON.stringify(output),
    ]);
  }
  return isQuiet({ by_routine: true }, { text: noNewsPhrase() }, missed);
};

const page = (title: string): Ask => ({ name: "wiki_read", page: title });
const file = (document: string): Ask => {
  const ask = readCall(
    [{ arguments: JSON.stringify({ document }), name: "docs_read" }],
    ["docs_read"]
  );
  if (!ask) {
    throw new Error("Expected a valid document lookup");
  }
  return ask;
};
const listing: Ask = { folder: null, name: "docs_list" };
const issues = (q: string, service = "Tracker"): Ask => ({
  arguments: { q },
  name: "service_read",
  service,
  tool: "find_issues",
});

const GONE = { available: false };
const whole = (title: string) => ({
  text: "Three wait",
  title,
  truncated: false,
});
const cutShort = (title: string) => ({ text: "Three", title, truncated: true });
const said = (more: object = {}) => ({ note: "", ...more, said: "No pears" });

describe("a routine's run with nothing new", () => {
  it("ends without a message when all it looked up came whole", () => {
    expect(
      quietAfter(
        [page("Calls"), whole("Calls")],
        [listing, { documents: [], folders: [] }],
        [issues("pear"), said()]
      )
    ).toBeTruthy();
  });

  it.each<[string, Looked, Looked]>([
    ["page", [page("Calls"), GONE], [page("Prices"), whole("Prices")]],
    [
      "file",
      [file("calls.txt"), GONE],
      [file("d2"), { id: "d2", name: "prices.txt", path: "Team/prices.txt" }],
    ],
    [
      "folder",
      [{ folder: "Calls", name: "docs_list" }, GONE],
      [listing, { documents: [], folders: [] }],
    ],
  ])(
    "doesn't take another %s for the one that isn't there",
    (_what, gone, other) => {
      expect(quietAfter(gone, other)).toBeFalsy();
      expect(quietAfter(other, gone)).toBeFalsy();
    }
  );

  it("takes the same page once it is there", () => {
    expect(
      quietAfter([page("Calls"), GONE], [page("Calls"), whole("Calls")])
    ).toBeTruthy();
  });

  it("takes one of the files a name stands for, and no other", () => {
    const asked: Looked = [
      file("calls.txt"),
      { ambiguous: true, available: false, use: "the document id" },
    ];
    const read = (name: string, cut = false): Looked => [
      file("d1"),
      { id: "d1", name, path: `Team/${name}`, truncated: cut },
    ];
    expect(quietAfter(asked, read("calls.txt"))).toBeTruthy();
    expect(quietAfter(asked, read("prices.txt"))).toBeFalsy();
    expect(quietAfter(asked, read("calls.txt", true))).toBeFalsy();
    expect(
      quietAfter([file("calls.txt"), GONE], read("calls.txt"))
    ).toBeFalsy();
    expect(quietAfter(read("calls.txt", true), read("calls.txt"))).toBeTruthy();
    const byPath: Looked = [file("Team/calls.txt"), asked[1]];
    expect(quietAfter(byPath, read("calls.txt"))).toBeTruthy();
  });

  it("never takes a matching name for a different file that came cut", () => {
    const cut: Looked = [
      file("d2"),
      { id: "d2", name: "calls.txt", truncated: true },
    ];
    const other: Looked = [file("d1"), { id: "d1", name: "d2" }];
    expect(quietAfter(cut, other)).toBeFalsy();
  });

  it.each<[string, Looked, Looked]>([
    [
      "page",
      [page("Calls"), cutShort("Calls")],
      [page("Prices"), whole("Prices")],
    ],
    [
      "list of files",
      [listing, { documents: [], folders: [], truncated: true }],
      [file("d1"), { id: "d1", name: "calls.txt", path: "Team/calls.txt" }],
    ],
    [
      "search",
      [
        { name: "wiki_search", query: "calls" },
        { pages: [], truncated: true },
      ],
      [{ name: "wiki_search", query: "prices" }, []],
    ],
    [
      "answer of a service",
      [issues("pear"), said({ cut: true })],
      [issues("plum"), said()],
    ],
  ])("doesn't take a %s that came cut for all of it", (_what, cut, other) => {
    expect(quietAfter(cut)).toBeFalsy();
    expect(quietAfter(cut, other)).toBeFalsy();
    expect(quietAfter(other, cut)).toBeFalsy();
  });

  it("takes a page that came cut once it comes whole", () => {
    expect(
      quietAfter(
        [page("Calls"), cutShort("Calls")],
        [page("Calls"), whole("Calls")]
      )
    ).toBeTruthy();
  });
});

// What has a step in this run: of services, only the one it has.
const ours = (ask: Ask): boolean =>
  !("service" in ask) || ask.service === "Tracker";

const went = (...looked: Looked[]) =>
  wentIn(
    {
      items: [],
      lookups: looked.map(([ask], i) => ({ ask, callId: `call_${i}` })),
    },
    looked.map(([, output]) => JSON.stringify(output)),
    ours
  );

describe("how a round went, for the steps of its run", () => {
  it("went well only when all of it came, and whole", () => {
    expect(
      went([page("Calls"), whole("Calls")], [issues("pear"), said()])
    ).toBe("done");
    expect(went([page("Calls"), cutShort("Calls")])).toBe("partly");
    expect(went([page("Calls"), whole("Calls")], [page("Prices"), GONE])).toBe(
      "partly"
    );
    expect(went([page("Prices"), GONE])).toBe("failed");
    expect(went([issues("pear"), { error: "failed" }])).toBe("failed");
  });

  it("isn't told of what has no step, as a service whose name the agent made up", () => {
    const made: Looked = [
      issues("pear", "Secret desk"),
      { error: "unknown_service" },
    ];
    expect(went([page("Calls"), whole("Calls")], made)).toBe("done");
    expect(went(made)).toBeUndefined();
  });
});
