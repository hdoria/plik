// A question of the Leve that opens where a button was: the second click of a
// double click lands on what took its place, and answers nothing. A click of its
// own does, and so do Enter and Space.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { L, setLang } from "../src/shared/lang";
import type {
  Invite,
  Person,
  Routine,
  RoutineInput,
} from "../src/shared/types";
import type { VaultLogin } from "../src/shared/vault";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  Node: window.Node,
  window,
});
Object.assign(document, { oninput: null });

const { focus, press } = keyboardOf({ document, window });
focusShows(window, () => true);

const PEOPLE: Person[] = [
  { about: "", id: "ana", name: "Ana", role: "owner" },
  { about: "", id: "bia", name: "Bia", role: "member" },
];
const INVITE: Invite = {
  about: "",
  createdAt: Date.now(),
  createdBy: "ana",
  expiresAt: Date.now() + 86_400_000,
  id: "convite",
  name: "Caio",
  role: "member",
};
const LOGIN: VaultLogin = {
  agents: [],
  createdAt: 1,
  id: "um",
  origin: "https://um.example",
  updatedAt: 1,
  username: "ana",
};
const CALLED: Routine = {
  agentId: "lia",
  conversationId: "d1",
  createdAt: 0,
  enabled: true,
  id: "chamada",
  name: "Chamada",
  prompt: "Leia o que chegou.",
  schedule: { days: [], time: "" },
  trigger: {
    kind: "webhook",
    outside: {
      check: "github",
      id: "endereco",
      url: "https://um.example/gatilho/endereco",
      via: "server",
    },
    token: "chave-de-teste",
  },
};
const ROUTINE: Routine = {
  agentId: "lia",
  conversationId: "d1",
  createdAt: 0,
  enabled: true,
  id: "resumo",
  name: "Resumo",
  prompt: "Me dá um resumo.",
  schedule: { days: [1], time: "10:00" },
};

const done = {
  removePerson: vi.fn<(id: string) => Promise<void>>(),
  removeVaultLogin: vi.fn<(id: string) => Promise<void>>(),
  revokeInvite: vi.fn<(id: string) => Promise<void>>(),
  routineOutside: vi.fn<(id: string, on: boolean) => Promise<Routine>>(),
  runRoutine: vi.fn<(id: string) => void>(),
  saveRoutine: vi.fn<(routine: RoutineInput) => Promise<Routine>>(),
};
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  const state = (): State => ({
    ...real.getState(),
    people: PEOPLE,
    ready: true,
    routines: [ROUTINE, CALLED],
    you: "ana",
  });
  return {
    ...real,
    ...done,
    getState: state,
    loadOlder: vi.fn<typeof real.loadOlder>(),
    routineCalls: async () => await Promise.resolve({ calls: [], waited: 0 }),
    useInvites: () => [INVITE],
    useStore: <T,>(select: (s: State) => T): T => select(state()),
    vaultLogins: async () => await Promise.resolve([LOGIN]),
  };
});

const { createRoot } = await import("react-dom/client");
const { LeveLogins } =
  await import("../src/renderer/src/components/leve/Logins");
const { RoutinePage } =
  await import("../src/renderer/src/components/leve/Routine");
const { PeoplePage } =
  await import("../src/renderer/src/components/leve/team/People");

let root: Root;
const doing = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
const button = (label: string): Element | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === label
  );
// `count`: which click of the same burst it is, as the browser tells it.
const click = async (el: Element | undefined, count: number): Promise<void> => {
  await doing(() => {
    el!.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), {
        detail: count,
      })
    );
  });
};

beforeEach(() => {
  setLang("pt");
  vi.clearAllMocks();
  done.removePerson.mockResolvedValue();
  done.removeVaultLogin.mockResolvedValue();
  done.revokeInvite.mockResolvedValue();
  done.routineOutside.mockResolvedValue(CALLED);
  done.saveRoutine.mockResolvedValue(ROUTINE);
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await doing(() => {
    root.unmount();
  });
  await focus(undefined);
});

interface Place {
  // What the second click lands on, and what it would do.
  answer: () => string;
  does: keyof typeof done;
  // What is beside it, and stays there.
  beside: () => string;
  // What the double click was meant for, and how to get there.
  asked: () => string;
  first?: () => Element | undefined;
  page: ReactNode;
  what: string;
}
const ask = async ({ asked, first, page }: Place): Promise<void> => {
  await doing(() => {
    root.render(page);
  });
  if (first !== undefined) {
    await click(first(), 1);
  }
  await click(button(asked()), 1);
};
const deletingRoutine = {
  asked: () => L("ui.leve.routine.no"),
  first: () => button(L("ui.leve.routine.delete")),
  page: <RoutinePage id="resumo" />,
};
const places: Place[] = [
  {
    answer: () => L("ui.leve.logins.deleteIt"),
    asked: () => L("ui.leve.logins.delete"),
    beside: () => L("ui.leve.logins.no"),
    does: "removeVaultLogin",
    first: () => document.querySelector("button.lv-set__row")!,
    page: <LeveLogins />,
    what: "deleting a login",
  },
  {
    answer: () => L("ui.leve.team.people.cancelTheInvite"),
    asked: () => L("ui.leve.team.people.cancelTheInvite"),
    beside: () => L("ui.leve.team.people.keepIt"),
    does: "revokeInvite",
    page: <PeoplePage id="invite:convite" />,
    what: "taking an invite back",
  },
  {
    answer: () => L("ui.leve.team.peopleRemove.removeName", { name: "Bia" }),
    asked: () => L("ui.leve.team.people.removeFromTucano"),
    beside: () => L("ui.leve.team.peopleRemove.cancel"),
    does: "removePerson",
    page: <PeoplePage id="bia" />,
    what: "removing a person",
  },
  {
    answer: () => L("ui.routineOutside.stop"),
    asked: () => L("ui.routineOutside.stopReceivingFromTheInternet"),
    beside: () => L("ui.routineOutside.no"),
    does: "routineOutside",
    page: <RoutinePage id="chamada" />,
    what: "stopping a routine's calls from the internet",
  },
  {
    ...deletingRoutine,
    answer: () => L("ui.leve.routine.pause"),
    beside: () => L("ui.leve.routine.doItNow"),
    does: "saveRoutine",
    what: "pausing the routine just kept",
  },
  {
    ...deletingRoutine,
    answer: () => L("ui.leve.routine.doItNow"),
    beside: () => L("ui.leve.routine.pause"),
    does: "runRoutine",
    what: "running the routine just kept",
  },
];

describe.each(places)("$what", (place) => {
  it("takes no second click of a double click", async () => {
    await ask(place);
    await click(button(place.answer()), 2);
    expect(done[place.does]).not.toHaveBeenCalled();
    expect(button(place.answer())).toBeDefined();
    expect(button(place.beside())).toBeDefined();
  });

  it("takes a click of its own", async () => {
    await ask(place);
    await click(button(place.answer()), 1);
    expect(done[place.does]).toHaveBeenCalledOnce();
  });

  it.each(["Enter", " "])("takes the key %j", async (key) => {
    await ask(place);
    await focus(button(place.answer()));
    await press(key);
    expect(done[place.does]).toHaveBeenCalledOnce();
  });
});
