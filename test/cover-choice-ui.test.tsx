// Who covers for me, on the owner's people page left open while the team changes: whoever the list shows is whom the
// button sends, someone who can cover by then.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { CoreEvent } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
const nothing = (): void => undefined;
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: { getItem: () => null, removeItem: nothing, setItem: nothing },
  matchMedia: () => ({
    addEventListener: nothing,
    matches: false,
    removeEventListener: nothing,
  }),
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate: nothing, viewing: nothing } });

let emit: (event: CoreEvent) => void = nothing;
const rpc = vi.fn<(method: string, params: unknown) => Promise<unknown>>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => {
  const real = await original();
  return {
    ...real,
    // oxlint-disable-next-line no-unsafe-type-assertion -- answers as the test says
    call: (async (method: string, params: unknown) =>
      await rpc(method, params)) as typeof real.call,
    connect: async (apply) => {
      emit = apply;
      await Promise.resolve();
    },
    disconnect: nothing,
  };
});

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { PeoplePane } = await import("../src/renderer/src/components/People");

const ana: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const bruno: Person = { about: "", id: "bruno", name: "Bruno", role: "member" };
const carla: Person = { about: "", id: "carla", name: "Carla", role: "member" };
const davi: Person = { about: "", id: "davi", name: "Davi", role: "member" };
// Someone who sees only part of the team covers for no one.
const cut = (person: Person): Person => ({
  ...person,
  access: { agents: [], channels: [], mode: "picked", sectors: [] },
});

const at = document.querySelector<HTMLElement>("#root");
if (at === null) {
  throw new Error("no root");
}
let root: Root;
const settle = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
// Who is in the team with Ana by now, as the page hears it.
const withAna = async (...others: Person[]): Promise<void> => {
  await settle(() => {
    emit({ people: [ana, ...others], type: "people" });
  });
};
const open = async (): Promise<void> => {
  await settle(() => {
    root.render(<PeoplePane />);
  });
};
const list = (): Element | null => document.querySelector(".cover-row select");
const pick = async ({ id }: Person): Promise<void> => {
  await settle(() => {
    const select = list();
    Object.defineProperty(select, "value", { configurable: true, value: id });
    select?.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};
// Whom the list shows, and whom the button sends when pressed then.
const chosen = async (): Promise<unknown[]> => {
  rpc.mockClear();
  await settle(() => {
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === L("ui.people.set"))
      ?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  return [
    list()?.querySelector("option[selected]")?.textContent,
    ...rpc.mock.calls,
  ];
};
const until: unknown = expect.any(Number);
const sends = ({ id, name }: Person): unknown[] => [
  name,
  ["setDelegation", { to: id, until }],
];

describe("who covers for me, with the page open", () => {
  beforeAll(async () => {
    rpc.mockResolvedValueOnce({
      agents: [],
      approvals: [],
      artifacts: [],
      browsers: [],
      computers: [],
      connectors: [],
      conversations: [],
      memories: [],
      messages: [],
      people: [ana],
      routines: [],
      settings: { language: "en", theme: "system" },
      skills: [],
      you: "ana",
    });
    await store.start();
  });

  beforeEach(() => {
    setLang("en");
    rpc.mockReset();
    rpc.mockResolvedValue([]);
    root = createRoot(at);
  });

  afterEach(async () => {
    await settle(() => {
      root.unmount();
    });
  });

  it.each([
    ["leaves", [carla]],
    ["sees only part of the team", [cut(bruno), carla]],
  ])(
    "is someone who still can once whoever it proposed %s",
    async (_what, left) => {
      await withAna(bruno, carla);
      await open();
      await expect(chosen()).resolves.toStrictEqual(sends(bruno));
      await withAna(...left);
      await expect(chosen()).resolves.toStrictEqual(sends(carla));
    }
  );

  it("stays whoever was picked by hand for as long as they can", async () => {
    await withAna(bruno, carla, davi);
    await open();
    await pick(davi);
    await expect(chosen()).resolves.toStrictEqual(sends(davi));
    // Who it proposes changes, and who was picked doesn't.
    await withAna(carla, davi);
    await expect(chosen()).resolves.toStrictEqual(sends(davi));
    await withAna(carla, cut(davi));
    await expect(chosen()).resolves.toStrictEqual(sends(carla));
    // Able to again, Davi is still the one this person picked.
    await withAna(carla, davi);
    await expect(chosen()).resolves.toStrictEqual(sends(davi));
  });

  it("can be whoever comes to while no one could", async () => {
    await withAna(cut(bruno));
    await open();
    expect(list()).toBeNull();
    await withAna(cut(bruno), carla);
    await expect(chosen()).resolves.toStrictEqual(sends(carla));
    await withAna(bruno, carla);
    await pick(carla);
    await expect(chosen()).resolves.toStrictEqual(sends(carla));
  });
});
