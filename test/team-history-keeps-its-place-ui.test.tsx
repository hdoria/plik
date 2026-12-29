// "Who left" and "Activity" in People and roles, when what they ask of the
// server fails. Without an answer each one stays, with what it had and the
// failure said in it. A refusal can mean that the reader lost access, so both
// leave. What comes after "Try again" is in own-try-again-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { ACTIVITY_PAGE_SIZE } from "../src/shared/administration";
import { L } from "../src/shared/lang";
import type { Method, Result } from "../src/shared/rpc";
import type { ActivityEntry, Person } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<!doctype html><html><body><button id="elsewhere"></button><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: {
    getItem: () => null,
    removeItem: vi.fn<() => void>(),
    setItem: vi.fn<() => void>(),
  },
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  Node: window.Node,
  window,
});
// React checks for it before it listens for typing.
Object.assign(document, { oninput: null });
const scrollIntoView = vi.fn<(this: Element) => void>();
Object.assign(window.HTMLElement.prototype, { scrollIntoView });

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
let now: Partial<State> = {};
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T =>
      select({ ...real.getState(), ...now }),
  };
});

// What reaches the page's port, and what comes back for each: the answer, a
// refusal, or word that the connection was lost meanwhile.
interface Asked {
  id: number;
  method: Method;
  params: unknown;
}
let answers: { [M in Method]?: Result<M> } = {};
const fails = new Map<Method, "refused" | "silent">();
let asked: Asked[] = [];
// Held back until the test lets them go.
const held = new Map<Method, () => void>();
const back = (method: Method): object => {
  const how = fails.get(method);
  if (how === "refused") {
    return { code: "not-allowed", error: "internal details" };
  }
  return how === "silent" ? { transport: 502 } : { result: answers[method] };
};
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (one: Asked): void => {
    asked.push(one);
    const data = structuredClone({ ...back(one.method), id: one.id });
    const answer = (): void => {
      port.onmessage({ data });
    };
    if (held.has(one.method)) {
      held.set(one.method, answer);
    } else {
      queueMicrotask(answer);
    }
  },
};
const arrive = (): void => {
  const event = new window.Event("message");
  Object.assign(event, { data: "core:port", ports: [port], source: window });
  window.dispatchEvent(event);
};
Object.assign(window, { tucano: { connect: arrive } });
const paramsOf = (method: Method): unknown[] =>
  asked.filter((one) => one.method === method).map((one) => one.params);
const methods = (): Method[] => asked.map((one) => one.method);

const { createRoot } = await import("react-dom/client");
const { TeamHistory } =
  await import("../src/renderer/src/components/TeamHistory");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");

let root: Root;
const seconds = async (n: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(n * 1000);
  });
};
// The three times a read is asked for again by itself, and a little more.
const LAST = 14;
const draw = async (): Promise<void> => {
  setServed({
    postgres: {
      methods: ["activity", "purgePerson", "removedPeople"],
      timeZone: "UTC",
    },
  });
  await act(async () => {
    root.render(<TeamHistory confirmed owner people={[]} suspended={[]} />);
    await vi.advanceTimersByTimeAsync(0);
  });
};
const fire = async (el: Element, type: string): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new window.Event(type, { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
};

const page = (): Element => document.querySelector("#root")!;
const WHO_LEFT = L("ui.leve.team.people.whoLeft");
const ACTIVITY = L("ui.people.activity");
const card = (title: string): Element | undefined =>
  [...page().querySelectorAll(".card")].find((one) =>
    one.textContent.startsWith(title)
  );
const rowsOf = (title: string): string[] =>
  [...(card(title)?.querySelectorAll('[role="listitem"]') ?? [])].map(
    (row) => row.textContent
  );
const buttonIn = (
  place: Element | null | undefined,
  label: string
): HTMLButtonElement | undefined =>
  [...(place?.querySelectorAll("button") ?? [])].find(
    (one) => one.textContent === label
  );
const press = async (
  el: HTMLButtonElement | null | undefined
): Promise<void> => {
  if (el === null || el === undefined) {
    throw new Error("nothing to press");
  }
  el.focus();
  await fire(el, "click");
};
const choice = (): HTMLSelectElement => {
  const el = card(ACTIVITY)?.querySelectorAll("select").item(1);
  if (el === undefined) {
    throw new Error("nothing to choose from");
  }
  return el;
};
const choose = async (kind: string): Promise<void> => {
  const select = choice();
  select.focus();
  const option = select.querySelector<HTMLOptionElement>(
    `option[value="${kind}"]`
  );
  option!.selected = true;
  await fire(select, "change");
};

const alerts = (): Element[] => [...page().querySelectorAll('[role="alert"]')];
const again = (): HTMLButtonElement | null | undefined =>
  alerts().at(0)?.querySelector("button");
const failsIn = (title: string): void => {
  expect(alerts()).toHaveLength(1);
  expect(card(title)?.querySelectorAll('[role="alert"]')).toHaveLength(1);
};
// Where a card says what came, which has the focus of what left it. The first
// one of the page is of both cards.
const voices = (place: Element | undefined): Element[] => [
  ...(place?.querySelectorAll('.sr-only[role="status"]') ?? []),
];
const said = (): string[] =>
  voices(page())
    .map((one) => one.textContent)
    .filter((words) => words !== "");
const loaded = (names: string): string => L("ui.agentPage.loaded", { names });

const entry: ActivityEntry = {
  at: 5000,
  id: "entry",
  kind: "invite.revoked",
  personId: "noa",
};
const FULL = Array.from({ length: ACTIVITY_PAGE_SIZE }, (_, i) => ({
  ...entry,
  id: `entry-${i}`,
}));
const NOA = {
  about: "",
  id: "noa",
  name: "Noa",
  removedAt: 2,
  role: "member" as const,
};
const ARI = { ...NOA, id: "ari", name: "Ari", removedAt: 1 };

beforeEach(async () => {
  vi.useFakeTimers();
  now = { agents: [], invitesRev: 0, people: [ANA], ready: true, you: ANA.id };
  answers = { activity: [entry], removedPeople: [NOA, ARI] };
  fails.clear();
  held.clear();
  asked = [];
  scrollIntoView.mockClear();
  await connect(vi.fn<() => void>());
  root = createRoot(page());
  document.querySelector<HTMLElement>("#elsewhere")?.focus();
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  setServed({});
  vi.useRealTimers();
});

describe("the activity, without an answer", () => {
  it("keeps the choice, and never shows the last one's entries as its answer", async () => {
    await draw();
    fails.set("activity", "silent");
    await choose("invite");
    const select = choice();
    await seconds(LAST);
    expect(choice()).toBe(select);
    expect(document.activeElement).toBe(select);
    expect(rowsOf(ACTIVITY)).toStrictEqual([]);
    expect(card(ACTIVITY)?.textContent).not.toContain(
      L("ui.people.nothingHereYet")
    );
    failsIn(ACTIVITY);
    expect(rowsOf(WHO_LEFT)).toHaveLength(2);

    fails.clear();
    asked = [];
    await press(again());
    expect(methods()).toStrictEqual(["activity"]);
    expect(paramsOf("activity")).toStrictEqual([{ kind: "invite" }]);
    expect(rowsOf(ACTIVITY)).toHaveLength(1);
    expect(alerts()).toHaveLength(0);
    expect(said()).toStrictEqual([loaded(ACTIVITY)]);
    expect(document.activeElement).toBe(voices(card(ACTIVITY))[0]);
  });

  it("asks again with the choice made since", async () => {
    await draw();
    fails.set("activity", "silent");
    await choose("invite");
    await seconds(LAST);
    await choose("agent");
    expect(alerts()).toHaveLength(0);
    await seconds(LAST);
    fails.clear();
    asked = [];
    await press(again());
    expect(paramsOf("activity")).toStrictEqual([{ kind: "agent" }]);
  });

  it("keeps the older entries that came, and asks for the same page again", async () => {
    answers = { ...answers, activity: FULL };
    await draw();
    fails.set("activity", "silent");
    asked = [];
    await press(buttonIn(card(ACTIVITY), L("ui.people.older")));
    const button = buttonIn(card(ACTIVITY), L("ui.account.loading"));
    // It has the focus while they come, and asks once.
    expect(document.activeElement).toBe(button);
    expect(button?.disabled).toBeFalsy();
    await press(button);
    expect(asked).toHaveLength(1);
    await seconds(LAST);
    expect(rowsOf(ACTIVITY)).toHaveLength(ACTIVITY_PAGE_SIZE);
    failsIn(ACTIVITY);
    // Just before "Try again", and after the entries.
    const [place] = voices(card(ACTIVITY));
    expect(document.activeElement).toBe(place);
    expect(place?.nextElementSibling).toBe(alerts()[0]);
    expect(place?.previousElementSibling?.getAttribute("role")).toBe("list");

    fails.clear();
    answers = { ...answers, activity: [{ ...entry, id: "older" }] };
    asked = [];
    await press(again());
    expect(paramsOf("activity")).toStrictEqual([
      { before: entry.at, beforeId: FULL.at(-1)?.id },
    ]);
    expect(rowsOf(ACTIVITY)).toHaveLength(ACTIVITY_PAGE_SIZE + 1);
    expect(said()).toStrictEqual([loaded(ACTIVITY)]);
    expect(document.activeElement).toBe(place);
  });

  it("keeps the keyboard there when the last page comes, with no failure", async () => {
    answers = { ...answers, activity: FULL };
    await draw();
    answers = { ...answers, activity: [{ ...entry, id: "older" }] };
    await press(buttonIn(card(ACTIVITY), L("ui.people.older")));
    expect(rowsOf(ACTIVITY)).toHaveLength(ACTIVITY_PAGE_SIZE + 1);
    expect(card(ACTIVITY)?.querySelectorAll("button")).toHaveLength(0);
    expect(document.activeElement).toBe(voices(card(ACTIVITY))[0]);
    expect(said()).toStrictEqual([]);
  });

  it("leaves the keyboard where it went meanwhile", async () => {
    answers = { ...answers, activity: FULL };
    await draw();
    fails.set("activity", "silent");
    await press(buttonIn(card(ACTIVITY), L("ui.people.older")));
    const select = choice();
    select.focus();
    await seconds(LAST);
    failsIn(ACTIVITY);
    expect(document.activeElement).toBe(select);
  });

  it("keeps the entries when it is news that had it read again", async () => {
    await draw();
    fails.set("activity", "silent");
    now = { ...now, invitesRev: 1 };
    await draw();
    expect(rowsOf(ACTIVITY)).toHaveLength(1);
    await seconds(LAST);
    expect(rowsOf(ACTIVITY)).toHaveLength(1);
    failsIn(ACTIVITY);
    expect(document.activeElement?.id).toBe("elsewhere");
  });
});

describe("who left, without an answer", () => {
  it("fails alone, and is asked for alone", async () => {
    fails.set("removedPeople", "silent");
    await draw();
    await choose("invite");
    await seconds(LAST);
    failsIn(WHO_LEFT);
    expect(card(WHO_LEFT)?.textContent).not.toContain(
      L("ui.people.nothingHereYet")
    );
    expect(rowsOf(ACTIVITY)).toHaveLength(1);

    fails.clear();
    asked = [];
    await press(again());
    expect(methods()).toStrictEqual(["removedPeople"]);
    expect(rowsOf(WHO_LEFT)).toHaveLength(2);
    expect(said()).toStrictEqual([loaded(WHO_LEFT)]);
    expect(document.activeElement).toBe(voices(card(WHO_LEFT))[0]);
  });
});

const purgeOf = (name: string): HTMLButtonElement | undefined => {
  const row = [
    ...(card(WHO_LEFT)?.querySelectorAll('[role="listitem"]') ?? []),
  ].find((one) => one.textContent.startsWith(name));
  return buttonIn(row, L("ui.personExit.purge"));
};
const purge = async (name: string): Promise<void> => {
  await press(purgeOf(name));
  const dialog = document.querySelector('[role="dialog"]');
  await press(buttonIn(dialog, L("ui.people.deleteNow")));
};

describe("a deletion without an answer", () => {
  beforeEach(async () => {
    await draw();
    fails.set("purgePerson", "silent");
    await purge(NOA.name);
  });

  it("says that nobody knows, in its card, and keeps both", () => {
    failsIn(WHO_LEFT);
    expect(alerts()[0]?.textContent).toBe(
      `${L("ui.personExit.purgeFailed")} ${L("ui.panel.reload")}`
    );
    expect(document.activeElement).toBe(voices(card(WHO_LEFT))[0]);
    expect(rowsOf(WHO_LEFT)).toHaveLength(2);
    expect(rowsOf(ACTIVITY)).toHaveLength(1);
    // Asked for from the end of a long list, it would be out of sight.
    expect(scrollIntoView).toHaveBeenCalledOnce();
    expect(scrollIntoView.mock.contexts[0]).toBe(alerts()[0]);
  });

  it("is said again for each person", async () => {
    const heard = alerts()[0]?.firstChild;
    await purge(ARI.name);
    failsIn(WHO_LEFT);
    expect(heard?.isConnected).toBeFalsy();
    expect(purgeOf(ARI.name)).toBeUndefined();
    expect(purgeOf(NOA.name)).toBeUndefined();
    expect(document.activeElement).toBe(voices(card(WHO_LEFT))[0]);
    fails.clear();
    await press(again());
    expect(purgeOf(ARI.name)).toBeDefined();
    expect(purgeOf(NOA.name)).toBeDefined();
  });

  it("is never made again by itself, nor offered before the list is read", async () => {
    expect(purgeOf(NOA.name)).toBeUndefined();
    expect(purgeOf(ARI.name)).toBeDefined();
    fails.clear();
    await seconds(60);
    expect(paramsOf("purgePerson")).toStrictEqual([{ id: NOA.id }]);
    expect(purgeOf(NOA.name)).toBeUndefined();

    fails.set("removedPeople", "silent");
    await press(again());
    expect(purgeOf(NOA.name)).toBeUndefined();
    await seconds(LAST);
    expect(alerts()[0]?.textContent).toContain(L("ui.peopleRoles.couldntLoad"));
    expect(purgeOf(NOA.name)).toBeUndefined();
    fails.clear();
    await press(again());
    expect(purgeOf(NOA.name)).toBeDefined();
    expect(paramsOf("purgePerson")).toHaveLength(1);
  });

  it("leaves the activity alone when it wasn't made", async () => {
    asked = [];
    await press(again());
    expect(methods()).toStrictEqual(["removedPeople"]);
    expect(said()).toStrictEqual([loaded(WHO_LEFT)]);
  });

  it("is in both cards when it was made after all", async () => {
    answers = {
      activity: [
        { ...entry, id: "purged", kind: "person.purged", target: NOA.id },
        entry,
      ],
      removedPeople: [{ ...NOA, purgedAt: 9 }, ARI],
    };
    await press(again());
    expect(rowsOf(WHO_LEFT)[0]).toContain(L("ui.personExit.erased"));
    expect(purgeOf(NOA.name)).toBeUndefined();
    expect(rowsOf(ACTIVITY)[0]).toContain(
      L("ui.teamHistory.purged", { who: NOA.name })
    );
  });
});

test("a deletion without an answer takes nobody there who went elsewhere", async () => {
  await draw();
  fails.set("purgePerson", "silent");
  held.set("purgePerson", vi.fn<() => void>());
  await purge(NOA.name);
  expect(alerts()).toHaveLength(0);
  const select = choice();
  select.focus();
  await act(async () => {
    held.get("purgePerson")?.();
    await vi.advanceTimersByTimeAsync(0);
  });
  failsIn(WHO_LEFT);
  expect(document.activeElement).toBe(select);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

const bothLeft = (words: string): void => {
  expect(page().querySelectorAll(".card")).toHaveLength(0);
  expect(page().textContent).toBe(`${words} ${L("ui.peopleRoles.tryAgain")}`);
};

describe("a refusal", () => {
  it("of a deletion takes both cards away, and the keyboard to where it is said", async () => {
    await draw();
    fails.set("purgePerson", "refused");
    await purge(NOA.name);
    bothLeft(L("ui.personExit.purgeFailed"));
    const [place] = voices(page());
    expect(document.activeElement).toBe(place);
    expect(place?.nextElementSibling).toBe(alerts()[0]);
    await seconds(60);
    expect(paramsOf("purgePerson")).toHaveLength(1);
  });

  it.each(["activity", "removedPeople"] as const)(
    "of %s takes both cards away, also after no answer came",
    async (method) => {
      fails.set(method, "silent");
      await draw();
      await seconds(LAST);
      expect(page().querySelectorAll(".card")).toHaveLength(2);
      fails.set(method, "refused");
      await press(again());
      bothLeft(L("ui.peopleRoles.couldntLoad"));
      expect(document.activeElement).toBe(voices(page())[0]);
    }
  );

  it("of a choice moves the keyboard, which was in the cards", async () => {
    await draw();
    fails.set("activity", "refused");
    await choose("invite");
    bothLeft(L("ui.peopleRoles.couldntLoad"));
    expect(document.activeElement).toBe(voices(page())[0]);
  });

  it("leaves the keyboard alone when it was elsewhere", async () => {
    await draw();
    fails.set("activity", "refused");
    now = { ...now, invitesRev: 1 };
    await draw();
    bothLeft(L("ui.peopleRoles.couldntLoad"));
    expect(document.activeElement?.id).toBe("elsewhere");
  });

  it("leaves each card to say what comes of it, once", async () => {
    fails.set("activity", "refused");
    await draw();
    fails.set("activity", "silent");
    await press(again());
    await seconds(LAST);
    expect(said()).toStrictEqual([loaded(WHO_LEFT)]);
    failsIn(ACTIVITY);
    fails.clear();
    await press(again());
    expect(said()).toStrictEqual([loaded(WHO_LEFT), loaded(ACTIVITY)]);
  });
});
