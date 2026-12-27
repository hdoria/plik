// The rows of Leve's settings that turn into a field in their own place, from the
// keyboard: the Enter that opened the field, still held down, doesn't keep it, one
// pressed there does, and the focus goes back to the row. In a real browser, with
// the click that Enter is on a button: test/leve-edit-row-browser.test.ts.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import type { InboxDoc } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";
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
// React asks where the text of a longer field is selected.
Object.assign(window, { getSelection: () => ({}) });

const { active, focus, press } = keyboardOf({ document, window });
let byMouse = false;
focusShows(window, () => byMouse);
const given = vi.spyOn(window.HTMLElement.prototype, "focus");

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const BIA: Person = { about: "", id: "bia", name: "Bia", role: "member" };
const WAITING: InboxDoc = {
  doc: {
    catalogedAt: null,
    createdAt: 1,
    createdBy: "ana",
    filing: null,
    folderId: "f",
    hash: "ata",
    id: "ata",
    kind: "pdf",
    name: "Ata.pdf",
    officialVersion: null,
    origin: {},
    routineId: null,
    size: 1,
    status: "review",
    statusAt: null,
    statusBy: null,
    statusNote: "",
    summary: "",
    trashedAt: null,
    updatedAt: 1,
    updatedBy: "ana",
    version: 1,
  },
  folderPath: ["Atas"],
};
let people: Person[];
let documents: InboxDoc[];
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  const state = (): State => {
    const now = real.getState();
    return {
      ...now,
      inbox: { ...now.inbox, documents },
      people,
      ready: true,
      settings: {
        ...now.settings,
        workspaceLabel: "Padaria",
        workspaceName: "Ana",
      },
      you: "ana",
    };
  };
  return {
    ...real,
    getState: state,
    // The page is drawn again only when it is told to.
    updateSettings: (patch) => {
      asked.push(["updateSettings", patch]);
    },
    useStore: <T,>(select: (s: State) => T): T => select(state()),
  };
});

// What reached the server to be kept, in order.
const asked: [method: string, what: unknown][] = [];
const KEEPS = new Set<Method>(["docDecide", "setMyName"]);
async function fakeCall<M extends Method>(
  method: M,
  ...[params]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  if (KEEPS.has(method)) {
    asked.push([method, params]);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the lists the page reads are empty, and nothing reads the rest
  return [] as Result<M>;
}
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));

const { createRoot } = await import("react-dom/client");
const { LeveSettings } =
  await import("../src/renderer/src/components/leve/LeveSettings");
const { SharedWaiting } =
  await import("../src/renderer/src/components/leve/team/SharedWaiting");

let root: Root;
const doing = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
const show = async (node: ReactNode): Promise<void> => {
  await doing(() => {
    root.render(node);
  });
};
const button = (words: string): Element =>
  [...document.querySelectorAll("button")].find((b) =>
    b.textContent.includes(words)
  )!;
const click = async (el: Element): Promise<void> => {
  byMouse = true;
  await focus(el);
  await doing(() => {
    el.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
// The key that ends a character being composed. Whether the page took it.
const compose = async (key: string): Promise<boolean> => {
  const event = Object.assign(
    new window.Event("keydown", { bubbles: true, cancelable: true }),
    { isComposing: true, key }
  );
  await doing(() => {
    active().dispatchEvent(event);
  });
  return event.defaultPrevented;
};
const write = async (text: string): Promise<void> => {
  const field = active();
  // linkedom gives a field without a type none, and React hears only a text one.
  if (field.matches("input") && !field.hasAttribute("type")) {
    field.setAttribute("type", "text");
  }
  await doing(() => {
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      field.matches("textarea")
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  setLang("pt");
  byMouse = false;
  people = [ANA];
  documents = [];
  asked.length = 0;
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await doing(() => {
    root.unmount();
  });
  await focus(undefined);
});

interface Row {
  keeps: [method: string, what: unknown];
  title: Parameters<typeof L>[0];
  who: Person[];
}
const ROWS: Row[] = [
  {
    keeps: ["updateSettings", { workspaceName: "Outro" }],
    title: "ui.leve.leveSettings.whatTheTeamCallsYou",
    who: [ANA],
  },
  {
    keeps: ["setMyName", { name: "Outro" }],
    title: "ui.leve.leveSettings.name",
    who: [ANA, BIA],
  },
  {
    keeps: ["updateSettings", { workspaceLabel: "Outro" }],
    title: "ui.leve.leveSettings.companyName",
    who: [ANA, BIA],
  },
];

describe.each(ROWS)("the row $title", ({ keeps, title, who }) => {
  const row = (): Element =>
    [...document.querySelectorAll("button.lv-set__row")].find((b) =>
      b.querySelector(".lv-set__text")!.textContent.startsWith(L(title))
    )!;
  const field = (): Element | null =>
    document.querySelector(`input[aria-label="${L(title)}"]`);
  const open = async (): Promise<void> => {
    await focus(row());
    await press("Enter");
  };
  beforeEach(async () => {
    people = who;
    await show(<LeveSettings />);
  });

  it("stays a field while the Enter that opened it is held down", async () => {
    await open();
    await press("Enter", { repeat: true });
    await press("Enter", { repeat: true });
    expect(field()).not.toBeNull();
    expect(active()).toBe(field());
    await write("Outro");
    expect(asked).toStrictEqual([]);
  });

  it("keeps what was typed once with an Enter pressed there, and has the focus again", async () => {
    await open();
    await write("Outro");
    // Taken by the page: in a browser it would go on to press the row.
    await expect(press("Enter")).resolves.toBeTruthy();
    expect(asked).toStrictEqual([keeps]);
    expect(field()).toBeNull();
    expect(active()).toBe(row());
  });

  it("isn't opened again by that Enter still held down", async () => {
    await open();
    await write("Outro");
    await press("Enter");
    await press("Enter", { repeat: true });
    expect(field()).toBeNull();
    expect(asked).toStrictEqual([keeps]);
    await press("Enter");
    expect(active()).toBe(field());
  });

  it("keeps nothing with Esc, and has the focus again", async () => {
    await open();
    await write("Outro");
    await press("Escape");
    expect(field()).toBeNull();
    expect(active()).toBe(row());
    await press("Tab");
    expect(asked).toStrictEqual([]);
  });

  it.each(["Enter", "Escape"])(
    "stays a field with the %s that ends a character being composed",
    async (key) => {
      await open();
      await write("Outro");
      await expect(compose(key)).resolves.toBeFalsy();
      expect(active()).toBe(field());
      expect(asked).toStrictEqual([]);
    }
  );

  it("keeps what was typed when Tab leaves it, which goes on to what is next", async () => {
    await open();
    await write("Outro");
    await press("Tab");
    expect(asked).toStrictEqual([keeps]);
    expect(field()).toBeNull();
    expect(active()).not.toBe(document.body);
    expect(active()).not.toBe(row());
  });

  it("keeps what was typed when the mouse goes elsewhere, and the focus stays there", async () => {
    await open();
    await write("Outro");
    const other = document.querySelector("select")!;
    await focus(other);
    expect(asked).toStrictEqual([keeps]);
    expect(field()).toBeNull();
    expect(active()).toBe(other);
  });

  it("shows the focus it has again only to whoever came by the keyboard", async () => {
    await open();
    given.mockClear();
    await press("Escape");
    expect(given.mock.calls).toStrictEqual([
      [{ focusVisible: true, preventScroll: false }],
    ]);
    await click(row());
    // A field shows it always.
    byMouse = false;
    given.mockClear();
    await write("Outro");
    await press("Enter");
    expect(active()).toBe(row());
    expect(given.mock.calls).toStrictEqual([
      [{ focusVisible: false, preventScroll: true }],
    ]);
  });
});

// Not a row, but a button that turns into a field in its place all the same. What
// was typed there stays when it is put away.
describe("what must change in a file that waits", () => {
  const ask = L("ui.leve.team.sharedWaiting.askForChanges");
  beforeEach(async () => {
    people = [ANA, BIA];
    documents = [WAITING];
    await show(<SharedWaiting />);
    await focus(button(ask));
    await press("Enter");
    await write("Falta a data");
    await press("Escape");
    await focus(button(ask));
    await press("Enter");
  });

  it("isn't sent by the Enter that opened the field again, still held down", async () => {
    await expect(press("Enter", { repeat: true })).resolves.toBeTruthy();
    expect(active()).toBe(document.querySelector("textarea"));
    expect(asked).toStrictEqual([]);
  });

  it.each(["Enter", "Escape"])(
    "stays open with the %s that ends a character being composed",
    async (key) => {
      await expect(compose(key)).resolves.toBeFalsy();
      expect(active()).toBe(document.querySelector("textarea"));
      expect(asked).toStrictEqual([]);
    }
  );

  it("is sent once by an Enter pressed there", async () => {
    await press("Enter");
    expect(asked).toStrictEqual([
      [
        "docDecide",
        {
          id: "ata",
          note: "Falta a data",
          ok: false,
          version: WAITING.doc.version,
        },
      ],
    ]);
  });
});
