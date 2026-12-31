// "Who left" and "Activity" in People and roles, while the team changes under
// whoever reads them. A change of the people may be the loss of the reader's own
// access: nothing of the history is there until the server says who reads. Then
// it comes back as it was, with the keyboard where it was. What happens without
// an answer is in team-history-keeps-its-place-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { ACTIVITY_PAGE_SIZE } from "../src/shared/administration";
import { L } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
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
Object.assign(document, { oninput: null });
const scrollIntoView = vi.fn<() => void>();
Object.assign(window.HTMLElement.prototype, { scrollIntoView });
const HEIGHT = 640;
Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", {
  configurable: true,
  value: HEIGHT,
});

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const BIA: Person = { about: "", id: "bia", name: "Bia", role: "member" };
let now: Partial<State> = {};
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T =>
      select({ ...real.getState(), ...now }),
  };
});

// ---------- the server ----------

interface Departed {
  about: string;
  id: string;
  name: string;
  purgedAt?: number;
  removedAt: number;
  role: "member";
}
let team: {
  log: ActivityEntry[];
  permissions: string[];
  reader: Person;
  removed: Departed[];
};
interface Wanted {
  beforeId?: string;
  id?: string;
  kind?: string;
  personId?: string;
}
const page = (want: Wanted): ActivityEntry[] => {
  const all = team.log.filter(
    (e) =>
      (want.personId === undefined || e.personId === want.personId) &&
      (want.kind === undefined || e.kind.startsWith(`${want.kind}.`))
  );
  const from = all.findIndex((e) => e.id === want.beforeId) + 1;
  return all.slice(from, from + ACTIVITY_PAGE_SIZE);
};
const answerTo = (method: Method, want: Wanted): unknown => {
  if (method === "activity") {
    return page(want);
  }
  if (method === "peopleAndRoles") {
    const { permissions, reader } = team;
    return {
      access: { id: reader.id, permissions, role: reader.role, roles: [] },
      members: [],
      people: now.people,
      roles: [],
    };
  }
  if (method === "purgePerson") {
    team.removed = team.removed.map((p) =>
      p.id === want.id ? { ...p, purgedAt: 9 } : p
    );
    return null;
  }
  return team.removed;
};
// What was asked, in order. One of a method that is held waits to be let go. The
// server does what it was asked either way, unless it refuses.
interface Asked {
  answer: () => void;
  method: Method;
  params: Wanted;
}
let asked: Asked[] = [];
const held = new Set<Method>();
const fails = new Map<Method, "refused" | "silent">();
const back = (method: Method, params: Wanted): object => {
  const how = fails.get(method);
  if (how === "refused") {
    return { code: "not-allowed", error: "internal details" };
  }
  const result = answerTo(method, params);
  return how === "silent" ? { transport: 502 } : { result };
};
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (one: { id: number; method: Method; params?: Wanted }): void => {
    const { id, method, params = {} } = one;
    const data = structuredClone({ ...back(method, params), id });
    const answer = (): void => {
      port.onmessage({ data });
    };
    asked.push({ answer, method, params });
    if (!held.has(method)) {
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

const { flushSync } = await import("react-dom");
const { createRoot } = await import("react-dom/client");
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");

// ---------- the page ----------

let root: Root;
const during = async (what: () => void): Promise<void> => {
  await act(async () => {
    what();
    await vi.advanceTimersByTimeAsync(0);
  });
};
const seconds = async (n: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(n * 1000);
  });
};
// At once, as the store draws what it hears: before what else waits to be drawn.
const draw = async (): Promise<void> => {
  await during(() => {
    flushSync(() => {
      root.render(<PeopleRolesPage />);
    });
  });
};
// The last one held of a method is answered; `letGo` holds the next no more.
const answerLast = async (method: Method): Promise<void> => {
  await during(() => {
    asked.findLast((one) => one.method === method)?.answer();
  });
};
const letGo = async (method: Method): Promise<void> => {
  held.delete(method);
  await answerLast(method);
};
const fire = async (el: Element, type: string): Promise<void> => {
  await during(() => {
    el.dispatchEvent(new window.Event(type, { bubbles: true }));
  });
};
const WHO_LEFT = L("ui.leve.team.people.whoLeft");
const ACTIVITY = L("ui.people.activity");
const card = (title: string): Element | undefined =>
  [...document.querySelectorAll(".card")].find((one) =>
    one.textContent.startsWith(title)
  );
const rowsIn = (title: string): Element[] => [
  ...(card(title)?.querySelectorAll('[role="listitem"]') ?? []),
];
const buttonIn = (
  where: Element | null | undefined,
  label: string
): HTMLButtonElement | undefined =>
  [...(where?.querySelectorAll("button") ?? [])].find(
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
const older = (): HTMLButtonElement | undefined =>
  buttonIn(card(ACTIVITY), L("ui.people.older"));
const PERSON = "ui.people.person";
const KIND = "ui.people.kind";
type Filter = typeof KIND | typeof PERSON;
const filter = (label: Filter): HTMLSelectElement => {
  const el = card(ACTIVITY)?.querySelector<HTMLSelectElement>(
    `select[aria-label="${L(label)}"]`
  );
  if (el === null || el === undefined) {
    throw new Error("nothing to choose from");
  }
  return el;
};
const chosen = (label: Filter): string | undefined =>
  [...filter(label).querySelectorAll("option")].find((o) => o.selected)
    ?.textContent;
const choose = async (label: Filter, value: string): Promise<void> => {
  const select = filter(label);
  select.focus();
  select.querySelector<HTMLOptionElement>(
    `option[value="${value}"]`
  )!.selected = true;
  await fire(select, "change");
};
const rowOf = (name: string): Element | undefined =>
  rowsIn(WHO_LEFT).find((row) => row.textContent.startsWith(name));
const purgeOf = (name: string): HTMLButtonElement | undefined =>
  buttonIn(rowOf(name), L("ui.personExit.purge"));
const dialog = (): Element | null => document.querySelector('[role="dialog"]');
const purge = async (name: string): Promise<void> => {
  await press(purgeOf(name));
  await press(buttonIn(dialog(), L("ui.people.deleteNow")));
};
const alert = (): Element | null => document.querySelector('[role="alert"]');
const said = (): string[] =>
  [...document.querySelectorAll('.sr-only[role="status"]')]
    .map((one) => one.textContent)
    .filter((words) => words !== "");
const erased = (name: string): string =>
  `${name}. ${L("ui.personExit.erased")}`;
const place = (): HTMLElement => {
  const box = document.querySelector<HTMLElement>(".people-roles__history");
  if (box === null) {
    throw new Error("no place for the history");
  }
  return box;
};

const height = (): string => place().style.getPropertyValue("min-height");

// Someone comes, goes or changes: everyone's page hears of it.
const people = async (...list: Person[]): Promise<void> => {
  now = { ...now, people: list.length > 0 ? list : [ANA, { ...BIA }] };
  await draw();
};
const invites = async (): Promise<void> => {
  now = { ...now, invitesRev: (now.invitesRev ?? 0) + 1 };
  await draw();
};

const FULL = ACTIVITY_PAGE_SIZE;
const did = (id: string, at = 1): ActivityEntry => ({
  at,
  id,
  kind: "invite.revoked",
  personId: "noa",
});
const many = (n: number, name: string): ActivityEntry[] =>
  Array.from({ length: n }, (_, i) => did(`${name}-${i}`));
const NOA: Departed = {
  about: "",
  id: "noa",
  name: "Noa",
  removedAt: 2,
  role: "member",
};
const ARI: Departed = { ...NOA, id: "ari", name: "Ari", removedAt: 1 };

beforeEach(async () => {
  vi.useFakeTimers();
  now = {
    agents: [],
    invitesRev: 0,
    people: [ANA, BIA],
    ready: true,
    you: ANA.id,
  };
  team = {
    log: many(4 * FULL, "old"),
    permissions: ["manage_members"],
    reader: ANA,
    removed: [NOA, ARI],
  };
  fails.clear();
  held.clear();
  asked = [];
  await connect(vi.fn<() => void>());
  setServed({
    postgres: {
      methods: ["activity", "peopleAndRoles", "purgePerson", "removedPeople"],
      timeZone: "UTC",
    },
  });
  root = createRoot(document.querySelector("#root")!);
  document.querySelector<HTMLElement>("#elsewhere")?.focus();
  await draw();
});
afterEach(async () => {
  await during(() => {
    root.unmount();
  });
  setServed({});
  vi.useRealTimers();
});

const aloud = (): string | null | undefined =>
  card(ACTIVITY)?.querySelector('[role="list"]')?.getAttribute("aria-live");

describe("once the server says that the reader still has access", () => {
  it("comes back with the choice, and as far down as it was read", async () => {
    await choose(PERSON, "noa");
    await choose(KIND, "invite");
    await press(older());
    expect(rowsIn(ACTIVITY)).toHaveLength(2 * FULL);
    asked = [];
    held.add("activity");
    await people();
    expect(chosen(PERSON)).toBe("Noa");
    expect(chosen(KIND)).toBe(L("ui.people.invites"));
    expect(rowsIn(ACTIVITY)).toHaveLength(0);
    await letGo("activity");
    const choice = { kind: "invite", personId: "noa" };
    expect(paramsOf("activity")).toStrictEqual([
      choice,
      { ...choice, before: 1, beforeId: `old-${FULL - 1}` },
    ]);
    expect(rowsIn(ACTIVITY)).toHaveLength(2 * FULL);
    expect(older()).toBeDefined();
  });

  it("shows the first page without waiting for the others", async () => {
    await press(older());
    held.add("activity");
    await people();
    await answerLast("activity");
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL);
    await letGo("activity");
    expect(rowsIn(ACTIVITY)).toHaveLength(2 * FULL);
  });

  it("brings the older ones that were just asked for", async () => {
    held.add("activity");
    await press(older());
    held.clear();
    await people();
    expect(rowsIn(ACTIVITY)).toHaveLength(2 * FULL);
  });

  it("goes on bringing them when the people change again meanwhile", async () => {
    await press(older());
    held.add("activity");
    await people();
    await answerLast("activity");
    held.clear();
    await people();
    expect(rowsIn(ACTIVITY)).toHaveLength(2 * FULL);
  });

  it("asks for a new choice from its first page", async () => {
    await press(older());
    asked = [];
    await choose(KIND, "invite");
    expect(paramsOf("activity")).toStrictEqual([{ kind: "invite" }]);
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL);
  });

  it("does not read aloud again what was already there", async () => {
    expect(aloud()).toBe("polite");
    await people();
    expect(aloud()).toBe("off");
    // What happens from here on is news.
    team.log = [did("new"), ...team.log];
    await invites();
    expect(aloud()).toBe("polite");
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL + 1);
  });

  it("does not read them aloud for what happens as they come back", async () => {
    await press(older());
    held.add("activity");
    await people();
    // Every agent is sent again after a change of the people.
    now = { ...now, agents: [] };
    await draw();
    await letGo("activity");
    expect(rowsIn(ACTIVITY)).toHaveLength(2 * FULL);
    expect(aloud()).toBe("off");
  });

  it("brings no more than ten pages back", async () => {
    team.log = many(12 * FULL, "old");
    await people();
    for (let i = 0; i < 10; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await press(older());
    }
    expect(rowsIn(ACTIVITY)).toHaveLength(11 * FULL);
    await people();
    expect(rowsIn(ACTIVITY)).toHaveLength(10 * FULL);
    expect(older()).toBeDefined();
    expect(height()).toBeFalsy();
  });

  it("never says the id of a chosen person whose name is gone", async () => {
    await choose(PERSON, "noa");
    team.removed = [ARI];
    await people();
    expect(chosen(PERSON)).toBe(L("ui.people.someone2"));
    expect(filter(PERSON).textContent).not.toContain("noa");
    expect(paramsOf("activity").at(-1)).toStrictEqual({ personId: "noa" });
  });

  it("holds its height until it is whole again, and no longer", async () => {
    await press(older());
    held.add("peopleAndRoles");
    await people();
    expect(height()).toBe(`${HEIGHT}px`);
    held.add("activity");
    await letGo("peopleAndRoles");
    await answerLast("activity");
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL);
    expect(height()).toBe(`${HEIGHT}px`);
    await letGo("activity");
    expect(height()).toBeFalsy();
  });
});

// Nothing in the document, hidden or not: names, entries or what was chosen.
const nothingOfIt = (): void => {
  expect(card(ACTIVITY)).toBeUndefined();
  expect(card(WHO_LEFT)).toBeUndefined();
  const all = document.querySelector("#root")!.innerHTML;
  for (const words of ["Noa", "noa", "Ari", L("ui.people.revokedAnInvite")]) {
    expect(all).not.toContain(words);
  }
};

// Each ends with the reader before the history again.
const comesBack: [string, () => Promise<void>][] = [
  [
    "a refusal to say who reads",
    async () => {
      fails.set("peopleAndRoles", "refused");
      await people();
      nothingOfIt();
      fails.clear();
      await people();
    },
  ],
  [
    "a refusal to read it",
    async () => {
      fails.set("activity", "refused");
      await invites();
      nothingOfIt();
      fails.clear();
      await press(alert()?.querySelector("button"));
    },
  ],
  [
    "the permission going and coming back",
    async () => {
      team.permissions = [];
      await people();
      nothingOfIt();
      team.permissions = ["manage_members"];
      await people();
    },
  ],
  [
    "the role going and coming back",
    async () => {
      team.reader = { ...ANA, role: "member" };
      await people(team.reader, BIA);
      nothingOfIt();
      team.reader = ANA;
      await people();
    },
  ],
  [
    "news of a lesser role, taken back before the server answers",
    async () => {
      held.add("peopleAndRoles");
      await people({ ...ANA, role: "member" }, BIA);
      nothingOfIt();
      await people();
      await letGo("peopleAndRoles");
    },
  ],
  [
    "the owner becoming an administrator",
    async () => {
      team.reader = { ...ANA, role: "admin" };
      await people(team.reader, BIA);
    },
  ],
  [
    "someone else being the reader",
    async () => {
      team.reader = { ...ANA, id: "eva", name: "Eva" };
      now = { ...now, you: "eva" };
      await people(team.reader, BIA);
    },
  ],
];

describe("until the server says who reads", () => {
  it("shows nothing of it, and asks for nothing of it", async () => {
    await choose(PERSON, "noa");
    await purge("Noa");
    expect(said()).toStrictEqual([erased("Noa")]);
    held.add("peopleAndRoles");
    asked = [];
    await people();
    await invites();
    nothingOfIt();
    expect(asked.map((one) => one.method)).toStrictEqual(["peopleAndRoles"]);
    await letGo("peopleAndRoles");
    expect(chosen(PERSON)).toBe("Noa");
    // It was said already, and isn't news any more.
    expect(said()).toStrictEqual([]);
  });

  it("keeps the choice and its height while an answer may still come", async () => {
    await choose(KIND, "invite");
    fails.set("peopleAndRoles", "silent");
    await people();
    nothingOfIt();
    expect(height()).toBe(`${HEIGHT}px`);
    fails.clear();
    await seconds(1);
    expect(chosen(KIND)).toBe(L("ui.people.invites"));
    expect(height()).toBeFalsy();
  });

  it("lets its height go with the last try, and not before", async () => {
    fails.set("peopleAndRoles", "silent");
    asked = [];
    await people();
    for (const wait of [1, 3, 8.9]) {
      nothingOfIt();
      expect(height()).toBe(`${HEIGHT}px`);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await seconds(wait);
    }
    expect(height()).toBe(`${HEIGHT}px`);
    await seconds(0.1);
    expect(paramsOf("peopleAndRoles")).toHaveLength(4);
    nothingOfIt();
    expect(height()).toBeFalsy();
    // Whoever asks again has read on by now, and isn't moved.
    await press(alert()?.querySelector("button"));
    expect(height()).toBeFalsy();
    await seconds(60);
    fails.clear();
    await press(alert()?.querySelector("button"));
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL);
    expect(height()).toBeFalsy();
    // The next change starts over.
    held.add("peopleAndRoles");
    await people();
    expect(height()).toBe(`${HEIGHT}px`);
  });

  it("starts the tries over when the team changes between them", async () => {
    fails.set("peopleAndRoles", "silent");
    await people();
    await seconds(1);
    await people();
    await seconds(12.9);
    nothingOfIt();
    expect(height()).toBe(`${HEIGHT}px`);
    await seconds(0.1);
    expect(height()).toBeFalsy();
  });

  it("lets its height go at once with a refusal, also after a lost answer", async () => {
    fails.set("peopleAndRoles", "silent");
    await people();
    expect(height()).toBe(`${HEIGHT}px`);
    fails.set("peopleAndRoles", "refused");
    await seconds(1);
    nothingOfIt();
    expect(height()).toBeFalsy();
  });

  it("does not ask for the news that were waiting their turn", async () => {
    // The second change waits for the first to have been here a while.
    await invites();
    await invites();
    held.add("peopleAndRoles");
    await people();
    asked = [];
    await seconds(5);
    expect(asked).toStrictEqual([]);
  });

  it.each(comesBack)("starts over after %s", async (_name, happens) => {
    await choose(PERSON, "noa");
    await choose(KIND, "invite");
    await press(older());
    asked = [];
    await happens();
    expect(chosen(PERSON)).toBe(L("ui.people.everyone"));
    expect(chosen(KIND)).toBe(L("ui.people.everything"));
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL);
    expect(paramsOf("activity").at(-1)).toStrictEqual({});
    expect(card(ACTIVITY)?.contains(document.activeElement)).toBeFalsy();
  });

  it("never says whose data were deleted to who lost access", async () => {
    held.add("purgePerson");
    await purge("Noa");
    team.reader = { ...ANA, role: "member" };
    held.add("peopleAndRoles");
    await people(team.reader, BIA);
    await letGo("purgePerson");
    nothingOfIt();
    await letGo("peopleAndRoles");
    nothingOfIt();
    expect(said()).toStrictEqual([]);
  });

  it("never says whose data were deleted after a refusal, whatever comes late", async () => {
    held.add("purgePerson");
    await purge("Noa");
    held.add("removedPeople");
    held.add("activity");
    fails.set("activity", "refused");
    await letGo("purgePerson");
    const late = (["activity", "removedPeople"] as const).map((method) =>
      asked.findLast((one) => one.method === method)
    );
    await during(() => {
      // Both come before anything is drawn.
      for (const one of late) {
        one?.answer();
      }
    });
    nothingOfIt();
    fails.clear();
    held.clear();
    await press(alert()?.querySelector("button"));
    expect(said()).not.toContain(erased("Noa"));
    expect(rowsIn(WHO_LEFT)).toHaveLength(2);
  });

  it.each([
    ["purgePerson", "peopleAndRoles"],
    ["peopleAndRoles", "purgePerson"],
  ] as const)(
    "says that a deletion was refused, with the answers of %s and %s",
    async (first, second) => {
      await choose(PERSON, "noa");
      held.add("purgePerson");
      fails.set("purgePerson", "refused");
      await purge("Noa");
      held.add("peopleAndRoles");
      await people();
      await letGo(first);
      await letGo(second);
      nothingOfIt();
      expect(alert()?.textContent).toContain(L("ui.personExit.purgeFailed"));
      await press(alert()?.querySelector("button"));
      expect(alert()).toBeNull();
      expect(rowsIn(WHO_LEFT)).toHaveLength(2);
      expect(chosen(PERSON)).toBe(L("ui.people.everyone"));
    }
  );

  it("says it no more once the server refuses to have it read", async () => {
    await purge("Noa");
    expect(said()).toStrictEqual([erased("Noa")]);
    fails.set("activity", "refused");
    await invites();
    await seconds(1);
    expect(alert()).not.toBeNull();
    nothingOfIt();
  });
});

const isSaid = (): void => {
  expect(said()).toStrictEqual([erased("Noa")]);
  expect(rowOf("Noa")?.textContent).toContain(L("ui.personExit.erased"));
  expect(document.activeElement).toBe(rowOf("Noa"));
};

const inDoubt = (): void => {
  expect(said()).toStrictEqual([]);
  expect(alert()?.textContent).toContain(L("ui.personExit.purgeFailed"));
  expect(rowsIn(WHO_LEFT)).toHaveLength(2);
  expect(purgeOf("Noa")).toBeUndefined();
  expect(purgeOf("Ari")).toBeDefined();
  expect(paramsOf("purgePerson")).toHaveLength(1);
};

describe("someone's data, deleted", () => {
  it("is said with the name, and the keyboard is in the person's row", async () => {
    await purge("Noa");
    expect(purgeOf("Noa")).toBeUndefined();
    isSaid();
  });

  it("is said once when the team hears of it after the reader", async () => {
    held.add("removedPeople");
    await purge("Noa");
    // Not before the list says whose they were.
    expect(said()).toStrictEqual([]);
    await people();
    expect(said()).toStrictEqual([]);
    await letGo("removedPeople");
    isSaid();
    await people();
    expect(said()).toStrictEqual([]);
    expect(document.activeElement).toBe(rowOf("Noa"));
  });

  it("is said once when the team hears of it first", async () => {
    held.add("purgePerson");
    await purge("Noa");
    await people();
    expect(said()).toStrictEqual([]);
    await letGo("purgePerson");
    isSaid();
  });

  it("is said once when its answer comes before the list", async () => {
    held.add("purgePerson");
    await purge("Noa");
    held.add("removedPeople");
    await people();
    await letGo("purgePerson");
    expect(said()).toStrictEqual([]);
    await letGo("removedPeople");
    isSaid();
  });

  it("is said without a name when the list has them no more", async () => {
    held.add("removedPeople");
    await purge("Noa");
    team.removed = [ARI];
    await people();
    await letGo("removedPeople");
    expect(said()).toStrictEqual([L("ui.personExit.erased")]);
    expect(card(WHO_LEFT)?.contains(document.activeElement)).toBeTruthy();
  });

  it("is said when its answer is lost and the list has it", async () => {
    held.add("purgePerson");
    fails.set("purgePerson", "silent");
    await purge("Noa");
    await people();
    expect(rowOf("Noa")?.textContent).toContain(L("ui.personExit.erased"));
    await letGo("purgePerson");
    expect(alert()).toBeNull();
    isSaid();
  });

  it("is said when its answer is lost before the server says who reads", async () => {
    held.add("purgePerson");
    fails.set("purgePerson", "silent");
    await purge("Noa");
    held.add("peopleAndRoles");
    await people();
    await letGo("purgePerson");
    nothingOfIt();
    await letGo("peopleAndRoles");
    expect(alert()).toBeNull();
    isSaid();
    expect(height()).toBeFalsy();
  });

  it("is said when its answer is lost with the list on its way", async () => {
    held.add("purgePerson");
    fails.set("purgePerson", "silent");
    await purge("Noa");
    held.add("removedPeople");
    await people();
    await letGo("purgePerson");
    await letGo("removedPeople");
    expect(alert()).toBeNull();
    isSaid();
  });

  it.each(["before", "after"] as const)(
    "is in doubt when its answer is lost %s a list that lacks it",
    async (when) => {
      held.add("purgePerson");
      fails.set("purgePerson", "silent");
      await purge("Noa");
      team.removed = [NOA, ARI];
      if (when === "before") {
        held.add("removedPeople");
      }
      await people();
      await letGo("purgePerson");
      await letGo("removedPeople");
      inDoubt();
      // Another change of the people doesn't settle it, only who asks does. Nor
      // does it take the reader to the notice again.
      scrollIntoView.mockClear();
      await people();
      inDoubt();
      expect(scrollIntoView).not.toHaveBeenCalled();
      await press(buttonIn(alert(), L("ui.panel.reload")));
      expect(alert()).toBeNull();
      expect(purgeOf("Noa")).toBeDefined();
    }
  );
});

describe("a doubt about a deletion", () => {
  it("goes with everything else when the server refuses", async () => {
    held.add("purgePerson");
    fails.set("purgePerson", "silent");
    await purge("Noa");
    team.removed = [NOA, ARI];
    await letGo("purgePerson");
    inDoubt();
    fails.set("activity", "refused");
    await invites();
    nothingOfIt();
    fails.clear();
    await press(alert()?.querySelector("button"));
    expect(alert()).toBeNull();
    expect(purgeOf("Noa")).toBeDefined();
    expect(rowsIn(WHO_LEFT)).toHaveLength(2);
  });
});

describe("the keyboard", () => {
  it.each([PERSON, KIND] as const)(
    "goes back to the filter it was in, %s",
    async (label) => {
      filter(label).focus();
      held.add("peopleAndRoles");
      await people();
      // It waits where the history was, not at the top of the page.
      expect(document.activeElement).toBe(place().parentElement);
      await people();
      await letGo("peopleAndRoles");
      expect(document.activeElement).toBe(filter(label));
    }
  );

  it("goes back to what asks for older entries", async () => {
    older()?.focus();
    await people();
    expect(document.activeElement).toBe(older());
  });

  it("goes back there when the people change again before it is there", async () => {
    older()?.focus();
    held.add("activity");
    await people();
    expect(document.activeElement).toBe(place().parentElement);
    held.clear();
    await people();
    expect(document.activeElement).toBe(older());
  });

  it("goes back to whoever's deletion was about to be confirmed", async () => {
    await press(purgeOf("Ari"));
    expect(dialog()?.contains(document.activeElement)).toBeTruthy();
    await people();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(purgeOf("Ari"));
  });

  it("is not put on a button by who was only on the row", async () => {
    const row = rowOf("Ari");
    row?.querySelector("strong")?.closest<HTMLElement>("[tabindex]")?.focus();
    expect(document.activeElement).toBe(row);
    await people();
    expect(row?.isConnected).toBeFalsy();
    expect(document.activeElement).toBe(rowOf("Ari"));
  });

  it("stays in the card when what had it is gone", async () => {
    purgeOf("Ari")?.focus();
    team.removed = [NOA];
    await people();
    expect(card(WHO_LEFT)?.contains(document.activeElement)).toBeTruthy();
  });

  it("stays in the card when the list lacks whoever was deleted", async () => {
    held.add("purgePerson");
    await purge("Noa");
    team.removed = [ARI];
    await letGo("purgePerson");
    expect(said()).toStrictEqual([L("ui.personExit.erased")]);
    expect(card(WHO_LEFT)?.contains(document.activeElement)).toBeTruthy();
    await people();
    expect(card(WHO_LEFT)?.contains(document.activeElement)).toBeTruthy();
  });

  it("stays where it was all along, or went meanwhile", async () => {
    const elsewhere = document.querySelector<HTMLElement>("#elsewhere");
    await people();
    expect(document.activeElement).toBe(elsewhere);
    filter(KIND).focus();
    held.add("peopleAndRoles");
    await people();
    elsewhere?.focus();
    await letGo("peopleAndRoles");
    expect(document.activeElement).toBe(elsewhere);
  });
});

const invitesChange = async (times: number): Promise<void> => {
  for (let i = 0; i < times; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await invites();
  }
};

describe("an invite or an agent that changes", () => {
  it("keeps the older ones on their way, and those already here", async () => {
    await press(older());
    held.add("activity");
    await press(older());
    const waits = asked.at(-1);
    team.log = [did("new"), ...team.log];
    await invites();
    await letGo("activity");
    expect(rowsIn(ACTIVITY)).toHaveLength(2 * FULL + 1);
    await during(() => {
      waits?.answer();
    });
    expect(rowsIn(ACTIVITY)).toHaveLength(3 * FULL + 1);
  });

  it("puts what is new on top, once, and the rest stays as it is", async () => {
    team.log = [did("b", Date.UTC(2020, 1)), did("a", Date.UTC(2020, 0))];
    await people();
    const before = rowsIn(ACTIVITY);
    team.log = [did("c", Date.UTC(2021, 1)), ...team.log];
    now = { ...now, agents: [] };
    await draw();
    expect(before).toHaveLength(2);
    expect(rowsIn(ACTIVITY)).toHaveLength(3);
    // The very same rows, not others like them.
    for (const [i, row] of before.entries()) {
      expect(rowsIn(ACTIVITY)[i + 1]).toBe(row);
    }
    expect(rowsIn(ACTIVITY)[0]?.textContent).toContain("2021");
  });

  it("leaves no gap when more happened than fits a page", async () => {
    await press(older());
    team.log = [...many(FULL + 7, "new"), ...team.log];
    asked = [];
    await invites();
    expect(paramsOf("activity")).toHaveLength(2);
    expect(rowsIn(ACTIVITY)).toHaveLength(3 * FULL + 7);
    expect(older()).toBeDefined();
  });

  it("stops at ten pages of news, with the rest among the older ones", async () => {
    held.add("activity");
    await press(older());
    const waits = asked.at(-1);
    held.clear();
    team.log = [...many(12 * FULL, "new"), ...team.log];
    asked = [];
    await invites();
    expect(paramsOf("activity")).toHaveLength(10);
    expect(rowsIn(ACTIVITY)).toHaveLength(10 * FULL);
    // The older ones on their way would leave a gap: they are asked for from here.
    await during(() => {
      waits?.answer();
    });
    expect(paramsOf("activity").at(-1)).toStrictEqual({
      before: 1,
      beforeId: `new-${10 * FULL - 1}`,
    });
    expect(rowsIn(ACTIVITY)).toHaveLength(11 * FULL);
    expect(older()).toBeDefined();
  });

  it("is asked for once at a time, however many change", async () => {
    asked = [];
    held.add("activity");
    await invitesChange(20);
    expect(paramsOf("activity")).toHaveLength(1);
    await letGo("activity");
    await invitesChange(20);
    expect(paramsOf("activity")).toHaveLength(1);
    team.log = [did("last"), ...team.log];
    await seconds(1);
    expect(paramsOf("activity")).toHaveLength(2);
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL + 1);
    await seconds(60);
    expect(paramsOf("activity")).toHaveLength(2);
  });

  it("is brought by who asks again, after no answer came", async () => {
    fails.set("activity", "silent");
    team.log = [did("new"), ...team.log];
    await invites();
    await seconds(13);
    expect(alert()).not.toBeNull();
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL);
    fails.clear();
    await press(alert()?.querySelector("button"));
    expect(alert()).toBeNull();
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL + 1);
  });

  it("is not missed when it happens before the first page is here", async () => {
    held.add("activity");
    await people();
    team.log = [did("new"), ...team.log];
    await invites();
    expect(rowsIn(ACTIVITY)).toHaveLength(0);
    await letGo("activity");
    expect(rowsIn(ACTIVITY)).toHaveLength(FULL + 1);
  });

  it.each(["an answer", "a refusal"] as const)(
    "is not heard of in %s that comes after another choice",
    async (what) => {
      held.add("activity");
      if (what === "a refusal") {
        fails.set("activity", "refused");
      }
      team.log = [did("new"), ...team.log];
      await invites();
      const late = asked.at(-1);
      held.clear();
      fails.clear();
      await choose(KIND, "invite");
      const before = rowsIn(ACTIVITY);
      expect(before).toHaveLength(FULL);
      await during(() => {
        late?.answer();
      });
      expect(rowsIn(ACTIVITY)).toStrictEqual(before);
      expect(chosen(KIND)).toBe(L("ui.people.invites"));
      expect(alert()).toBeNull();
    }
  );

  it("leaves the keyboard on what asks for older entries", async () => {
    const button = older();
    button?.focus();
    await invites();
    expect(button?.isConnected).toBeTruthy();
    expect(document.activeElement).toBe(button);
  });
});
