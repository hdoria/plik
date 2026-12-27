// The link for several people on the page (docs/adr/0020): choosing it in the
// window that invites, what Pessoas e papéis says of it, turning it off and
// making another. The real store and components over a server of the test's own.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import type { AccessView } from "../src/shared/administration";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type {
  SharedInvite,
  SharedInviteState,
} from "../src/shared/shared-invite";

const noop = (): void => {};
const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, {
  innerHeight: 800,
  innerWidth: 1200,
  tucano: { onNavigate() {}, viewing() {} },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  location: {
    hostname: "popos.example.com",
    origin: "https://popos.example.com",
    pathname: "/",
  },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  window,
});
Object.defineProperty(globalThis.navigator, "clipboard", {
  configurable: true,
  value: { writeText },
});

type Answers = {
  [M in Method]?: () => Result<M> | Promise<Result<M>>;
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
let emit: (event: CoreEvent) => void = noop;
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: fakeCall,
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect() {},
}));

const { createRoot } = await import("react-dom/client");
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { SharedInviteReady } =
  await import("../src/renderer/src/components/SharedInviteReady");
const { setServed } = await import("../src/renderer/src/served");
const { NoAnswer, Refused } = await import("../src/renderer/src/rpc-errors");
const store = await import("../src/renderer/src/store");

const METHODS: Method[] = [
  "closeSharedInvite",
  "createSharedInvite",
  "invitePerson",
  "myEmail",
  "openInvites",
  "peopleAndRoles",
  "setPersonAccess",
  "sharedInvite",
];
let access: AccessView = {
  id: "me",
  permissions: ["invite_members"],
  role: "owner",
  roles: [],
};
const DAY = 86_400_000;
const open = (more: Partial<SharedInvite> = {}): SharedInvite => ({
  createdAt: Date.now(),
  createdBy: "me",
  expiresAt: Date.now() + 7 * DAY,
  id: "one",
  joined: 3,
  picked: false,
  status: "open",
  teams: ["Vendas"],
  ...more,
});

let root: Root;
let state: SharedInviteState;

beforeEach(async () => {
  const mount = document.querySelector("#root");
  if (mount === null) {
    throw new Error("No page");
  }
  root = createRoot(mount);
  state = { available: true };
  calls.length = 0;
  writeText.mockClear();
  answers = {
    closeSharedInvite: () => {
      state = { available: true };
    },
    createSharedInvite: () => {
      state = { available: true, link: open({ id: "two", joined: 0 }) };
      return { code: "secret-code", expiresAt: 1, id: "two" };
    },
    openInvites: () => [],
    peopleAndRoles: () => ({
      access,
      members: [],
      people: [{ id: "me", name: "Ana", role: access.role }],
      roles: [],
    }),
    sharedInvite: () => state,
    snapshot: () =>
      postgresSnapshot(
        {
          agents: [],
          boardReplies: [],
          conversations: [],
          former: [],
          managesAgents: false,
          messages: [],
          pendingDms: [],
          people: [{ about: "", id: "me", name: "Ana", role: access.role }],
          you: "me",
        },
        {
          agents: { manage: false, service: "available" },
          installation: "Team",
          methods: METHODS,
          name: "Ana",
          prefs: { language: "en" },
        }
      ),
  };
  await store.start();
});
afterEach(async () => {
  await act(async () => {
    store.openDialog(null);
    root.unmount();
    await Promise.resolve();
  });
  setServed({});
});

async function show(): Promise<void> {
  await act(async () => {
    root.render(
      <>
        <PeopleRolesPage />
        <Dialogs />
        <SharedInviteReady />
      </>
    );
    await Promise.resolve();
  });
}
const buttons = (label: string): Element[] =>
  [...document.querySelectorAll("button")].filter(
    (b) => b.textContent.trim() === label
  );
// `times`: quick clicks, before the page is drawn again.
const click = async (label: string, times = 1): Promise<void> => {
  const button = buttons(label).at(-1);
  if (button === undefined) {
    throw new Error(`No button says ${label}`);
  }
  await act(async () => {
    for (let n = 0; n < times; n += 1) {
      button.dispatchEvent(new window.Event("click", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
const news = async (): Promise<void> => {
  await act(async () => {
    emit({ type: "invites" });
    await Promise.resolve();
  });
};
const page = (): string => document.querySelector("#root")?.textContent ?? "";
const choices = (): (string | null)[] =>
  [
    ...document.querySelectorAll(
      '[aria-labelledby="invite-kind"] [role="radio"]'
    ),
  ].map((radio) => radio.getAttribute("aria-checked"));
const pickMany = async (): Promise<void> => {
  const many = [
    ...document.querySelectorAll(
      '[aria-labelledby="invite-kind"] [role="radio"]'
    ),
  ].at(-1);
  await act(async () => {
    many?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
const asked = (method: Method): unknown[] =>
  calls.filter(([called]) => called === method).map(([, sent]) => sent);

test("whoever invites picks between one person and a link for several, and reads what the link does before making it", async () => {
  await show();
  await click(L("ui.people.invite"));
  expect(choices()).toStrictEqual(["true", "false"]);
  expect(document.querySelector("#invite-email")).not.toBeNull();
  expect(page()).toContain(L("ui.sharedInvite.oneHint"));
  await pickMany();
  expect(choices()).toStrictEqual(["false", "true"]);
  // Nothing about whoever will come in is asked of whoever makes it.
  expect(document.querySelector("#invite-email")).toBeNull();
  expect(page()).toContain(L("ui.sharedInvite.warning"));
  expect(page()).not.toContain(L("ui.sharedInvite.replaces"));
  await click(L("ui.sharedInvite.create"), 2);
  expect(asked("createSharedInvite")).toStrictEqual([
    { access: { agents: [], channels: [], mode: "picked", sectors: [] } },
  ]);
  await click(L("ui.sharedInvite.copy"));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("secret-code")
  );
  await click(L("ui.invite.done"));
  await news();
  expect(page()).toContain("0 of 100 joined");
  expect(page()).not.toContain("secret-code");
});

const row = (): string =>
  document.querySelector('[data-testid="shared-invite"]')?.textContent ?? "";

test("the page says who made it, until when, and how many joined, and follows it", async () => {
  state = { available: true, link: open({ picked: true }) };
  await show();
  expect(row()).toContain("by Ana");
  expect(row()).toContain("works until");
  expect(row()).toContain("3 of 100 joined");
  expect(row()).toContain(L("ui.invite.seesWhatYouPicked"));
  expect(row()).toContain("Teams: Vendas");
  state = { available: true, link: open({ joined: 100, status: "full" }) };
  await news();
  expect(row()).toContain(L("ui.sharedInvite.full"));
  state = { available: true, link: open({ status: "expired" }) };
  await news();
  expect(row()).toContain(L("ui.peopleRoles.expired"));
  state = { available: true, link: open({ status: "stale" }) };
  await news();
  expect(row()).toContain(L("ui.sharedInvite.staleHow"));
  state = { available: true, ended: { at: 1, why: "person-gone" } };
  await news();
  expect(row()).toBe("");
  expect(page()).toContain(L("ui.sharedInvite.endedPersonGone"));
});

test("a link that would work says that it waits while the server sends no email", async () => {
  state = { available: true, link: open() };
  await show();
  expect(row()).not.toContain(L("ui.sharedInvite.waitsHow"));
  state = { available: false, link: open() };
  await news();
  expect(row()).toContain(L("ui.sharedInvite.waitsHow"));
  expect(row()).toContain(L("ui.sharedInvite.stale"));
  // One that is over says only that.
  state = { available: false, link: open({ status: "expired" }) };
  await news();
  expect(row()).toContain(L("ui.peopleRoles.expired"));
  expect(row()).not.toContain(L("ui.sharedInvite.waitsHow"));
});

test("making another says that the one there stops, and turns off only that one", async () => {
  state = { available: true, link: open() };
  await show();
  await click(L("ui.invite.makeAnotherLink"));
  expect(choices()).toStrictEqual(["false", "true"]);
  expect(page()).toContain(L("ui.sharedInvite.replaces"));
  // Someone else made another meanwhile: this screen had not read of it.
  answers.createSharedInvite = () => {
    state = { available: true, link: open({ id: "theirs" }) };
    throw new Refused("That changed", "changed");
  };
  await click(L("ui.sharedInvite.create"));
  expect(document.querySelector(".note--error")?.textContent).toBe(
    "That changed"
  );
  answers.createSharedInvite = () => ({
    code: "secret-code",
    expiresAt: 1,
    id: "two",
  });
  await click(L("ui.sharedInvite.create"));
  expect(
    asked("createSharedInvite").map((sent) =>
      typeof sent === "object" && sent !== null && "replaces" in sent
        ? sent.replaces
        : undefined
    )
  ).toStrictEqual(["one", "theirs"]);
});

test("turning it off is asked first, sent once, and the page says what the server kept", async () => {
  state = { available: true, link: open() };
  await show();
  await click(L("ui.sharedInvite.turnOff"));
  expect(asked("closeSharedInvite")).toStrictEqual([]);
  expect(page()).toContain(L("ui.sharedInvite.turnOffBody"));
  answers.closeSharedInvite = () => {
    throw new NoAnswer("No answer");
  };
  await click(L("ui.sharedInvite.turnOff"), 2);
  expect(asked("closeSharedInvite")).toStrictEqual([{ id: "one" }]);
  // No answer came, and the link still works there: the page goes on saying so.
  expect(page()).toContain("3 of 100 joined");
  answers.closeSharedInvite = () => {
    state = { available: true };
  };
  await click(L("ui.sharedInvite.turnOff"));
  await click(L("ui.sharedInvite.turnOff"));
  expect(document.querySelector('[data-testid="shared-invite"]')).toBeNull();
});

test("a link that couldn't be read says so, and trying again says that it came", async () => {
  answers.sharedInvite = () => {
    throw new Refused("No", "not-allowed");
  };
  await show();
  expect(page()).toContain(L("ui.peopleRoles.couldntLoad"));
  state = { available: true, link: open() };
  answers.sharedInvite = () => state;
  await click(L("ui.peopleRoles.tryAgain"));
  expect(page()).not.toContain(L("ui.peopleRoles.couldntLoad"));
  expect(page()).toContain(
    L("ui.agentPage.loaded", { names: L("ui.sharedInvite.many") })
  );
  expect(row()).toContain("3 of 100 joined");
});

test("without email there is no such choice, and the page says why", async () => {
  state = { available: false };
  await show();
  expect(page()).toContain(L("ui.sharedInvite.needsEmail"));
  await click(L("ui.people.invite"));
  expect(choices()).toStrictEqual([]);
  expect(page()).not.toContain(L("ui.sharedInvite.oneHint"));
});

test("a member who may invite is told nothing of it", async () => {
  access = { ...access, role: "member" };
  try {
    await store.start();
    await show();
    expect(asked("sharedInvite")).toStrictEqual([]);
    expect(page()).not.toContain(L("ui.sharedInvite.many"));
    await click(L("ui.people.invite"));
    expect(choices()).toStrictEqual([]);
  } finally {
    access = { ...access, role: "owner" };
  }
});
