// Who covers for me, on the people page left open while the team changes: whoever the list shows is whom the button
// sends, someone who can cover by then, also for a member, who isn't told what the others see.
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
const { Cover } =
  await import("../src/renderer/src/components/leve/team/PeopleYou");

const ana: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const bruno: Person = { about: "", id: "bruno", name: "Bruno", role: "member" };
const carla: Person = { about: "", id: "carla", name: "Carla", role: "member" };
const davi: Person = { about: "", id: "davi", name: "Davi", role: "member" };
// Someone who sees only part of the team covers for no one.
const cut = (person: Person): Person => ({
  ...person,
  access: { agents: [], channels: [], mode: "picked", sectors: [] },
});

// The same person as the server sends them to a member (src/core/access-policy.ts).
const cutForMembers = (person: Person): Person => ({
  ...person,
  coversNoOne: true,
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
// Everyone the list offers, and why the others aren't there, when it says so.
const offered = (): (string | null)[] =>
  [...document.querySelectorAll(".cover-row option")].map(
    (option) => option.textContent
  );
const reason = (): string | undefined =>
  document.querySelector(".access-cover-hint")?.textContent;
// Everyone offered in Simple.
const faces = (): (string | undefined)[] =>
  [...document.querySelectorAll(".lvt-pchip")].map(
    (face) => face.getAttribute("title")?.split(" · ")[0]
  );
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

  describe("as a member", () => {
    const eva: Person = { about: "", id: "eva", name: "Eva", role: "owner" };
    const me: Person = { ...ana, role: "member" };
    const withMe = async (...others: Person[]): Promise<void> => {
      await settle(() => {
        emit({ people: [...others, eva], type: "people" });
      });
    };

    it("is only someone the server takes, and says why the others aren't there", async () => {
      await withMe(me, cutForMembers(bruno), carla);
      await open();
      expect(offered()).toStrictEqual(["Carla", "Eva"]);
      expect(reason()).toBe(L("ui.people.onlyPeopleWhoCanSeeTheWhole"));
      await expect(chosen()).resolves.toStrictEqual(sends(carla));
      // Bruno comes to see the whole team, and Carla only part of it.
      await withMe(me, bruno, cutForMembers(carla));
      expect(offered()).toStrictEqual(["Bruno", "Eva"]);
      await expect(chosen()).resolves.toStrictEqual(sends(bruno));
      await withMe(me, cutForMembers(bruno), cutForMembers(carla));
      expect(offered()).toStrictEqual(["Eva"]);
      await expect(chosen()).resolves.toStrictEqual(sends(eva));
      await withMe(me, bruno, carla);
      expect(offered()).toStrictEqual(["Bruno", "Carla", "Eva"]);
      expect(reason()).toBeUndefined();
      await expect(chosen()).resolves.toStrictEqual(sends(bruno));
    });

    it("is chosen again once whoever was covering no longer can", async () => {
      const covered: Person = {
        ...me,
        delegateTo: "bruno",
        delegateUntil: Date.now() + 86_400_000,
      };
      await withMe(covered, bruno, carla);
      await open();
      expect(list()).toBeNull();
      await withMe(covered, cutForMembers(bruno), carla);
      expect(offered()).toStrictEqual(["Carla", "Eva"]);
    });

    it("is only someone the server takes in Simple too", async () => {
      const press = async (selector: string): Promise<void> => {
        await settle(() => {
          document
            .querySelector(selector)
            ?.dispatchEvent(new window.Event("click", { bubbles: true }));
        });
      };
      await withMe(me, cutForMembers(bruno), carla);
      await settle(() => {
        root.render(<Cover />);
      });
      expect(faces()).toStrictEqual(["Carla", "Eva"]);
      await press(".lvt-pchip");
      await press(".lv-btn--go");
      expect(rpc.mock.calls).toStrictEqual([
        ["setDelegation", { to: "carla", until }],
      ]);
      // Picked, and then sees only part of the team: gone from there, and nothing is sent.
      rpc.mockClear();
      await withMe(me, bruno, cutForMembers(carla));
      expect(faces()).toStrictEqual(["Bruno", "Eva"]);
      await press(".lv-btn--go");
      expect(rpc.mock.calls).toStrictEqual([]);
    });
  });
});
