// The room for files on the page (docs/server.md, "The room for files"): what Usage says of it to whoever runs the
// installation and what it asks before files go, and what each person sees of their own in "Your access". The real
// store and components over a server of the test's own.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { deferred } from "../src/runner/browser/deferred";
import { postgresSnapshot } from "../src/server/postgres-chat";
import type {
  AttachmentRoomReport,
  MyAttachmentRoom,
  ReleasedRoom,
} from "../src/shared/attachment-room";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { Conversation, UsageReport } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate() {}, viewing() {} } });
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  window,
});

type Answers = {
  [M in Method]?: () => Promise<Result<M>> | Result<M>;
};
let answers: Answers = {};
const calls: [Method, unknown][] = [];
async function fakeCall<M extends Method>(
  method: M,
  ...[p]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  calls.push([method, p]);
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`Nothing answers ${method}`);
  }
  return await Promise.resolve(answer());
}
let hear: (event: CoreEvent) => void = () => {};
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: fakeCall,
  connect: async (apply: typeof hear) => {
    hear = apply;
    await Promise.resolve();
  },
  disconnect() {},
}));

const { createRoot } = await import("react-dom/client");
const { UsagePage } = await import("../src/renderer/src/components/Usage");
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { roomSize } = await import("../src/renderer/src/room-size");
const { setServed } = await import("../src/renderer/src/served");
const store = await import("../src/renderer/src/store");

const MB = 1024 ** 2;
const usage: UsageReport = {
  apiUsd: 0,
  avgMs: 0,
  days: [{}],
  daysInMonth: 31,
  models: [],
  monthStart: 0,
  replies: 0,
  total: 0,
  who: [],
};
const report: AttachmentRoomReport = {
  limit: 4096 * MB,
  people: [
    {
      id: "bia",
      name: "Bia",
      part: { bytes: 300 * MB, files: 12, mark: "77" },
      unseen: 300 * MB,
      used: 500 * MB,
    },
    { id: "cai", name: "Cai", suspended: true, unseen: 90 * MB, used: 90 * MB },
    { id: "me", name: "Ana", used: 10 * MB },
  ],
  personLimit: 512 * MB,
  team: {
    part: { bytes: 2448 * MB, files: 1, mark: "-5" },
    used: 2448 * MB,
  },
  until: 1_700_000_000_000,
  used: 3048 * MB,
};
const channel: Conversation = {
  createdAt: 1,
  id: "general",
  kind: "channel",
  members: [],
  name: "general",
};

let root: Root;
beforeEach(() => {
  const mount = document.querySelector("#root");
  if (mount === null) {
    throw new Error("No page");
  }
  root = createRoot(mount);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  setServed({});
});

async function show(
  page: ReactNode,
  more: Answers,
  {
    methods = ["attachmentRoom", "releaseAttachmentRoom"],
    role = "admin",
  }: { methods?: Method[]; role?: "admin" | "member" } = {}
): Promise<void> {
  const snapshot = postgresSnapshot(
    {
      agents: [],
      boardReplies: [],
      conversations: [channel],
      former: [],
      managesAgents: false,
      messages: [],
      pendingDms: [],
      people: [{ about: "", id: "me", name: "Ana", role }],
      you: "me",
    },
    {
      agents: { manage: false, service: "available" },
      installation: "Team",
      methods: ["peopleAndRoles", "usage", ...methods],
      name: "Ana",
      prefs: { language: "en" },
    }
  );
  calls.length = 0;
  answers = { snapshot: () => snapshot, usage: () => usage, ...more };
  await store.start();
  await act(async () => {
    root.render(page);
    await Promise.resolve();
  });
}
const card = (): Element | null => document.querySelector(".usage-limit");
const rows = (): Element[] => [
  ...document.querySelectorAll(".file-room__list > li"),
];
const dialog = (): Element | null => document.querySelector("[role=dialog]");
const freeOf = (name: string): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>(
    `button[aria-label="${L("ui.attachmentRoom.freeOf", { name })}"]`
  );
const inDialog = (key: string): HTMLButtonElement | undefined =>
  [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (b) => b.textContent.trim() === L(key)
  );
const click = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => {
    if (el === null || el === undefined) {
      throw new Error("Nothing there");
    }
    el.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
const toasts = (): string[] => store.getState().toasts.map((t) => t.text);
const released = () => calls.filter(([m]) => m === "releaseAttachmentRoom");
const reads = () => calls.filter(([m]) => m === "attachmentRoom").length;

test("says a size as a person reads it", () => {
  setLang("en");
  expect(
    [
      0,
      1023,
      1536,
      5 * MB,
      5.26 * MB,
      512 * MB,
      4096 * MB,
      5000 * 1024 * MB,
    ].map(roomSize)
  ).toStrictEqual([
    "0 B",
    "1,023 B",
    "2 KB",
    "5 MB",
    "5.3 MB",
    "512 MB",
    "4 GB",
    "5,000 GB",
  ]);
  setLang("pt");
  expect(roomSize(1.5 * MB)).toBe("1,5 MB");
});

test("whoever runs the installation sees how much there is and whose", async () => {
  await show(<UsagePage />, { attachmentRoom: () => report });
  const said = card()?.textContent ?? "";
  expect(said).toContain("3 GB");
  expect(said).toContain(L("ui.attachmentRoom.usedOf", { limit: "4 GB" }));
  expect(said).toContain(
    L("ui.attachmentRoom.left", { left: "1 GB", percent: 74 })
  );
  const [bia, , ana, team] = rows().map((row) => row.textContent);
  expect(rows()).toHaveLength(4);
  expect(bia).toContain("500 MB");
  expect(bia).toContain(L("ui.attachmentRoom.unseen", { size: "300 MB" }));
  expect(bia).not.toContain(L("ui.attachmentRoom.onlyOwner"));
  // Each on its own line: they are sentences of their own, not one.
  expect(
    [...(rows()[1]?.querySelectorAll(".file-room__who > *") ?? [])].map(
      (line) => line.textContent
    )
  ).toStrictEqual([
    "Cai",
    L("ui.attachmentRoom.suspended"),
    L("ui.attachmentRoom.unseen", { size: "90 MB" }),
    L("ui.attachmentRoom.onlyOwner"),
  ]);
  expect(ana).toBe("Ana10 MB");
  expect(team).toContain("2.4 GB");
  expect(freeOf("Bia")).not.toBeNull();
  expect(freeOf("Cai")).toBeNull();
  expect(freeOf("Ana")).toBeNull();
});

test.each([
  [
    "someone who only reads the reports",
    { role: "member" as const },
    { attachmentRoom: () => report },
  ],
  ["an older server", { methods: [] }, {}],
])("%s has no such card, and asks for none", async (_who, how, more) => {
  await show(<UsagePage />, more, how);
  expect(card()).toBeNull();
  expect(reads()).toBe(0);
});

test("says that nobody can send files once it is full", async () => {
  await show(<UsagePage />, {
    attachmentRoom: () => ({ ...report, used: report.limit }),
  });
  expect(card()?.querySelector(".is-danger")?.textContent).toBe(
    L("ui.attachmentRoom.full")
  );
});

test("asks before anything goes, sends what was shown, and shows what is left", async () => {
  let now = report;
  await show(<UsagePage />, {
    attachmentRoom: () => now,
    releaseAttachmentRoom: () => ({ bytes: 300 * MB, files: 12 }),
  });
  const free = freeOf("Bia");
  free?.focus();
  await click(free);
  expect(dialog()?.textContent).toContain(
    L("ui.attachmentRoom.confirmTitle", { size: "300 MB" })
  );
  expect(dialog()?.textContent).toContain(
    L("ui.attachmentRoom.confirmPerson", {
      count: 12,
      name: "Bia",
      size: "300 MB",
    })
  );
  expect(released()).toStrictEqual([]);
  await click(inDialog("ui.dialogs.cancel"));
  expect(dialog()).toBeNull();
  expect(released()).toStrictEqual([]);

  await click(freeOf("Bia"));
  now = {
    ...report,
    people: report.people.slice(2),
    used: 2748 * MB,
  };
  await click(inDialog("ui.attachmentRoom.confirm"));
  expect(released()).toStrictEqual([
    [
      "releaseAttachmentRoom",
      { mark: "77", personId: "bia", until: report.until },
    ],
  ]);
  expect(dialog()).toBeNull();
  expect(toasts().at(-1)).toBe(
    L("ui.attachmentRoom.freed", { size: "300 MB" })
  );
  expect(reads()).toBe(2);
  expect(freeOf("Bia")).toBeNull();
  // The button went with what there was to free: the keyboard goes on from the card.
  expect(card()?.contains(document.activeElement)).toBeTruthy();
});

test("the team's part says that some may be in channels one reads", async () => {
  await show(<UsagePage />, {
    attachmentRoom: () => report,
    releaseAttachmentRoom: () => ({ bytes: 0, files: 0 }),
  });
  await click(freeOf(L("ui.attachmentRoom.team")));
  expect(dialog()?.textContent).toContain(
    L("ui.attachmentRoom.confirmTeam", { count: 1, size: "2.4 GB" })
  );
  await click(inDialog("ui.attachmentRoom.confirm"));
  expect(released()).toStrictEqual([
    ["releaseAttachmentRoom", { mark: "-5", until: report.until }],
  ]);
  expect(toasts().at(-1)).toBe(L("ui.attachmentRoom.nothingLeft"));
});

test("what was refused is said, and the numbers are read again", async () => {
  await show(<UsagePage />, {
    attachmentRoom: () => report,
    releaseAttachmentRoom: () => {
      throw new Error("They changed");
    },
  });
  await click(freeOf("Bia"));
  await click(inDialog("ui.attachmentRoom.confirm"));
  expect(toasts().at(-1)).toBe("They changed");
  expect(dialog()).toBeNull();
  expect(reads()).toBe(2);
});

test("once confirmed, there is nothing to cancel", async () => {
  const later = deferred<ReleasedRoom>();
  await show(<UsagePage />, {
    attachmentRoom: () => report,
    releaseAttachmentRoom: async () => await later.promise,
  });
  await click(freeOf("Bia"));
  await click(inDialog("ui.attachmentRoom.confirm"));
  await click(inDialog("ui.dialogs.cancel"));
  await click(inDialog("ui.attachmentRoom.confirm"));
  expect(dialog()).not.toBeNull();
  expect(released()).toHaveLength(1);
  await act(async () => {
    later.resolve({ bytes: 300 * MB, files: 12 });
    await Promise.resolve();
  });
  expect(dialog()).toBeNull();
  expect(toasts().at(-1)).toBe(
    L("ui.attachmentRoom.freed", { size: "300 MB" })
  );
});

const mine: MyAttachmentRoom = {
  largest: [
    {
      at: 5,
      bytes: 9 * MB,
      conversationId: "general",
      messageId: "m1",
      names: ["plan.pdf", "map.png", "list.csv"],
    },
    {
      agentId: "gone",
      at: 6,
      bytes: 2 * MB,
      conversationId: "dm",
      messageId: "m2",
      names: ["report.xlsx"],
    },
  ],
  limit: 512 * MB,
  used: 11 * MB,
};
const access = () => ({
  access: { id: "me", permissions: [], role: "member" as const, roles: [] },
  members: [],
  people: [{ id: "me", name: "Ana", role: "member" as const }],
  roles: [],
});

test("each person sees their own, and goes to the message of the largest", async () => {
  await show(
    <PeopleRolesPage />,
    { myAttachmentRoom: () => mine, peopleAndRoles: access },
    { methods: ["myAttachmentRoom"], role: "member" }
  );
  const you = document.querySelector("[data-testid=my-access]");
  expect(you?.textContent).toContain("11 MB");
  expect(you?.textContent).toContain(
    L("ui.attachmentRoom.left", { left: "501 MB", percent: 2 })
  );
  const [first, second] = rows();
  expect(first?.textContent).toContain(
    L("ui.attachmentRoom.more", { more: 2, name: "plan.pdf" })
  );
  expect(first?.textContent).toContain("general");
  expect(second?.textContent).toContain(
    L("ui.attachmentRoom.madeBy", { name: L("ui.conversation.agent3") })
  );
  await click(first?.querySelector("button"));
  expect(store.getState().view).toMatchObject({
    id: "general",
    kind: "conversation",
    message: "m1",
  });
});

test("many messages that lose their files at once are one question", async () => {
  vi.useFakeTimers();
  try {
    await show(
      <PeopleRolesPage />,
      { myAttachmentRoom: () => mine, peopleAndRoles: access },
      { methods: ["myAttachmentRoom"], role: "member" }
    );
    const asked = () => calls.filter(([m]) => m === "myAttachmentRoom").length;
    expect(asked()).toBe(1);
    // Each comes by itself, a moment after the other.
    const tell = hear;
    for (let n = 0; n < 30; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await act(async () => {
        tell({
          message: {
            at: 1,
            author: { id: "me", kind: "person" },
            conversationId: "general",
            filesRemoved: 1,
            id: `m${n}`,
            text: "",
          },
          type: "message_changed",
        });
        await vi.advanceTimersByTimeAsync(10);
      });
    }
    expect(asked()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(asked()).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});
