// Space and Esc held down on a list of choices, with a window over the page. The
// list acts as the key goes down and gives the focus to something else: the
// browser goes on repeating the key there. A Space would press a button of the
// window that a choice opened, as it is let go, and an Esc would close the window
// the list is in. Enter is in held-enter-ui, and the list alone in
// select-held-key-ui.
import { parseHTML } from "linkedom";
import { act, useState } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { setLang } from "../src/shared/lang";
import type { Agent, Connector, Person } from "../src/shared/types";
import { keyboardOf } from "./helpers/keyboard";

const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
const { document, window } = dom;
class Watcher {
  disconnect = vi.fn<() => void>();
  observe = vi.fn<() => void>();
}
let isDrawing = false;
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: Watcher,
  cancelAnimationFrame: vi.fn<() => void>(),
  document,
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
  // The next frame comes at once, but not to who asks for one at each frame.
  requestAnimationFrame: (draw: () => void): number => {
    if (!isDrawing) {
      isDrawing = true;
      draw();
      isDrawing = false;
    }
    return 0;
  },
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, {
  getSelection: () => ({ rangeCount: 0 }),
  innerHeight: 800,
  innerWidth: 1280,
  tucano: {},
});
Object.assign(window.HTMLElement.prototype, {
  getBoundingClientRect: () => ({
    bottom: 136,
    height: 36,
    left: 100,
    right: 300,
    top: 100,
    width: 200,
  }),
});

// linkedom has no capture phase: whoever asks for it is kept apart, and hears a
// key before what has the focus does.
type Hears = (event: Event) => void;
type KeyEvents = "keydown" | "keyup";
const isKey = (type: string): type is KeyEvents =>
  type === "keydown" || type === "keyup";
const firstToHear = [window, document].map((on: EventTarget) => {
  const hearing = {
    keydown: new Set<Hears>(),
    keyup: new Set<Hears>(),
  };
  const add = on.addEventListener.bind(on);
  const remove = on.removeEventListener.bind(on);
  Object.assign(on, {
    addEventListener: (type: string, hears: Hears, how?: unknown) => {
      if (how === true && isKey(type)) {
        hearing[type].add(hears);
      } else {
        add(type, hears);
      }
    },
    removeEventListener: (type: string, hears: Hears, how?: unknown) => {
      if (how === true && isKey(type)) {
        hearing[type].delete(hears);
      } else {
        remove(type, hears);
      }
    },
  });
  return hearing;
});
const { active, focus } = keyboardOf(dom);

vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));
// What a page asked of the server.
const asked = vi.fn<(method: string, params?: unknown) => void>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string, params?: unknown) => Promise<never>>(
    async (method, params) => {
      asked(method, params);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a page reads each of them as a list
      return [] as never;
    }
  ),
}));
let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { AccessPill } =
  await import("../src/renderer/src/components/AccessPill");
const { confirmDialog, Dialogs } =
  await import("../src/renderer/src/components/Dialogs");
const { Modal } = await import("../src/renderer/src/components/Modal");
const { AgentPage, ConnectorsPage } =
  await import("../src/renderer/src/components/Pages");
const { Select } = await import("../src/renderer/src/components/Select");
const { getState } = await import("../src/renderer/src/store");

let root: Root;
const doing = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
const click = async (on: Element): Promise<void> => {
  await doing(() => {
    on.dispatchEvent(
      new window.Event("click", { bubbles: true, cancelable: true })
    );
  });
};

interface Held {
  isComposing?: boolean;
  repeat?: boolean;
}
// A key on what has the focus, as a browser takes it there. Whether the page let
// it act.
const hear = async (
  type: KeyEvents,
  key: string,
  held: Held = {}
): Promise<boolean> => {
  const target = active();
  const event = Object.assign(
    new window.Event(type, { bubbles: true, cancelable: true }),
    { key, target, ...held }
  );
  const isOver = vi.spyOn(event, "stopImmediatePropagation");
  const isKept = vi.spyOn(event, "stopPropagation");
  for (const hearing of firstToHear) {
    for (const hears of hearing[type]) {
      if (isOver.mock.calls.length === 0) {
        // oxlint-disable-next-line no-await-in-loop -- one hears it after the other
        await doing(() => {
          hears(event);
        });
      }
    }
    if (isOver.mock.calls.length + isKept.mock.calls.length > 0) {
      return !event.defaultPrevented;
    }
  }
  await doing(() => {
    target.dispatchEvent(event);
  });
  return !event.defaultPrevented;
};

// What Space wrote in each field.
const written = new WeakMap<Element, string>();
// The button that Space went down on: the browser presses it as Space comes up.
let sunk: Element | undefined;
// A key going down, and what a browser does with it if the page lets it.
const press = async (key: string, held: Held = {}): Promise<void> => {
  const on = active();
  if (!(await hear("keydown", key, held))) {
    return;
  }
  if (on.matches("button, [type='checkbox']") && key === " ") {
    sunk = on;
  }
  if (on.matches("button") && key === "Enter") {
    await click(on);
  }
  if (on.matches("textarea, input:not([type='checkbox'])") && key === " ") {
    written.set(on, `${written.get(on) ?? ""} `);
  }
};
const letGo = async (key: string): Promise<void> => {
  await hear("keyup", key);
  const pressed = sunk;
  sunk = undefined;
  if (key === " " && pressed !== undefined && pressed === active()) {
    await click(pressed);
  }
};
// An odd number of times: what closed and opened again would look as if nothing
// had happened.
const holdOn = async (key: string): Promise<void> => {
  await press(key, { repeat: true });
  await press(key, { repeat: true });
  await press(key, { repeat: true });
};
const tap = async (key: string): Promise<void> => {
  await press(key);
  await letGo(key);
};

const windows = (): (string | null)[] =>
  [...document.querySelectorAll('[role="dialog"]')].map((one) =>
    one.getAttribute("aria-label")
  );
// The one of the window on top: the list says the same once it is picked.
const button = (label: string): Element =>
  [...document.querySelectorAll("button")].findLast(
    (one) => one.textContent.trim() === label
  )!;
const list = (label: string): Element =>
  document.querySelector(`[role="combobox"][aria-label="${label}"]`)!;
const isListOpen = (): boolean =>
  document.querySelector(".select__menu") !== null;
const isLevelOpen = (): boolean =>
  document.querySelector(".pill-pick.is-open") !== null;

// What is behind a window hears Esc on the browser's own window, as a thread, the
// board and the wiki do.
const behind = vi.fn<() => void>();
const hearBehind = (event: Event): void => {
  if ("key" in event && event.key === "Escape") {
    behind();
  }
};
const show = async (page: ReactNode): Promise<void> => {
  await doing(() => {
    root.render(
      <>
        {page}
        <Dialogs />
      </>
    );
  });
};

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const LIA: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "lia",
  id: "a1",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Lia",
  role: "",
  used: 0,
};
const TASKS: Connector = {
  auth: "none",
  id: "t1",
  kind: "remote",
  name: "Tarefas",
  status: "connected",
  tools: [],
  url: "https://tasks.example/mcp",
};

beforeEach(() => {
  setLang("pt");
  state = {
    ...getState(),
    agents: [LIA],
    connectors: [TASKS],
    people: [ANA],
    ready: true,
    tabs: { agent: "ferramentas", connectors: "services" },
    you: "ana",
  };
  sunk = undefined;
  asked.mockClear();
  behind.mockClear();
  window.addEventListener("keydown", hearBehind);
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await letGo(" ");
  await letGo("Enter");
  await letGo("Escape");
  await tap("Escape");
  await doing(() => {
    root.unmount();
  });
  window.removeEventListener("keydown", hearBehind);
});

const saved = (): unknown[] =>
  asked.mock.calls.filter(([method]) => method === "saveAgent");
const KEYS = [
  { key: " ", named: "Space" },
  { key: "Enter", named: "Enter" },
];

describe.each(KEYS)(
  "the $named that picks no guardrails for an agent",
  ({ key }) => {
    const QUESTION = "Deixar agir sem travas?";
    beforeEach(async () => {
      await show(<AgentPage id="a1" />);
      await focus(list("Nível de autonomia"));
      await tap("ArrowDown");
      await tap("End");
      await press(key);
    });

    it("doesn't answer the question it opens, however long it is held", async () => {
      expect(windows()).toStrictEqual([QUESTION]);
      expect(active()).toBe(button("Cancelar"));
      await holdOn(key);
      await letGo(key);
      expect(windows()).toStrictEqual([QUESTION]);
      await tap(key);
      expect(windows()).toHaveLength(0);
      expect(list("Nível de autonomia").textContent).toBe("Padrão");
      expect(saved()).toHaveLength(0);
    });

    it("leaves the question to a click, still held", async () => {
      await holdOn(key);
      await click(button("Sem travas"));
      expect(windows()).toHaveLength(0);
      expect(saved()).toStrictEqual([
        ["saveAgent", { agent: { ...LIA, autonomy: "free" }, channelIds: [] }],
      ]);
    });
  }
);

describe("the card of a connector", () => {
  it("opens it with a Space that doesn't close it, still held", async () => {
    await show(<ConnectorsPage />);
    await focus(document.querySelector(".catalog__card.is-mine")!);
    await press(" ");
    expect(windows()).toStrictEqual(["Tarefas"]);
    expect(active().getAttribute("title")).toBe("Fechar");
    await holdOn(" ");
    await letGo(" ");
    expect(windows()).toStrictEqual(["Tarefas"]);
    await tap(" ");
    expect(windows()).toHaveLength(0);
  });
});

// A page with a list whose choice opens a window, with what is given in it.
function Picks({
  children,
  onPick,
}: {
  children?: ReactNode;
  onPick?: () => void;
}): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Select
        aria-label="Agente"
        options={["Ana", "Bia"]}
        onChange={() => {
          setIsOpen(true);
          onPick?.();
        }}
      />
      {isOpen && children !== undefined && (
        <Modal
          title="Aberta"
          onClose={() => {
            setIsOpen(false);
          }}
        >
          {children}
        </Modal>
      )}
    </>
  );
}
// A window that its list closes as it picks.
function Quick(): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        abre
      </button>
      {isOpen && (
        <Modal
          title="Escolha"
          onClose={() => {
            setIsOpen(false);
          }}
        >
          <Select
            aria-label="Rápida"
            options={["Ana", "Bia"]}
            onChange={() => {
              setIsOpen(false);
            }}
          />
        </Modal>
      )}
    </>
  );
}
const pickWithSpace = async (label = "Agente"): Promise<void> => {
  await focus(list(label));
  await tap("ArrowDown");
  await press(" ");
};

describe("the Space that picked in a list, still held", () => {
  const said = vi.fn<(ok: boolean) => void>();
  const ask = async (): Promise<void> => {
    said(await confirmDialog({ confirm: "Mandar", title: "Mandar a fonte?" }));
  };
  const askNow = (): void => {
    void ask();
  };
  beforeEach(() => {
    said.mockClear();
  });

  it("doesn't say yes to a question with the focus on it", async () => {
    await show(<Picks onPick={askNow} />);
    await pickWithSpace();
    expect(active()).toBe(button("Mandar"));
    await holdOn(" ");
    await letGo(" ");
    expect(said).not.toHaveBeenCalled();
    await tap(" ");
    expect(said).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("doesn't when the list is in a window too", async () => {
    await show(
      <Modal title="Rotina" onClose={vi.fn<() => void>()}>
        <Picks onPick={askNow} />
      </Modal>
    );
    await pickWithSpace();
    expect(windows()).toStrictEqual(["Rotina", "Mandar a fonte?"]);
    await holdOn(" ");
    await letGo(" ");
    expect(said).not.toHaveBeenCalled();
    await tap(" ");
    expect(said).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("doesn't tick what has the focus in the window", async () => {
    const ticks = vi.fn<() => void>();
    await show(
      <Picks>
        <input autoFocus type="checkbox" onClick={ticks} />
      </Picks>
    );
    await pickWithSpace();
    expect(active().getAttribute("type")).toBe("checkbox");
    await holdOn(" ");
    await letGo(" ");
    expect(ticks).not.toHaveBeenCalled();
    await tap(" ");
    expect(ticks).toHaveBeenCalledOnce();
  });

  it("doesn't open again the window that it closed", async () => {
    await show(<Quick />);
    await focus(button("abre"));
    await tap(" ");
    await pickWithSpace("Rápida");
    expect(windows()).toHaveLength(0);
    expect(active()).toBe(button("abre"));
    await holdOn(" ");
    await letGo(" ");
    expect(windows()).toHaveLength(0);
    await tap(" ");
    expect(windows()).toStrictEqual(["Escolha"]);
  });
});

describe("a Space held down in a window", () => {
  it.each([
    { field: <input autoFocus />, named: "a field" },
    { field: <textarea autoFocus />, named: "a longer text" },
  ])("goes on writing in $named", async ({ field }) => {
    await show(<Picks>{field}</Picks>);
    await pickWithSpace();
    await holdOn(" ");
    await letGo(" ");
    // As it always did, also the one that opened the window.
    expect(written.get(active())).toBe("   ");
    await press(" ");
    await holdOn(" ");
    await letGo(" ");
    expect(written.get(active())).toBe("       ");
  });

  it("presses once the button it was pressed on, as it is let go", async () => {
    const presses = vi.fn<() => void>();
    await show(
      <Modal title="Rotina" onClose={vi.fn<() => void>()}>
        <button type="button" onClick={presses}>
          Rodar
        </button>
      </Modal>
    );
    await focus(button("Rodar"));
    await press(" ");
    await holdOn(" ");
    expect(presses).not.toHaveBeenCalled();
    await letGo(" ");
    expect(presses).toHaveBeenCalledOnce();
  });
});

// A form in a window, with a list, a level and a question over it.
function Form(): ReactNode {
  const [isOpen, setIsOpen] = useState(true);
  return (
    isOpen && (
      <Modal
        title="Rotina"
        onClose={() => {
          setIsOpen(false);
        }}
      >
        <input />
        <Select aria-label="Agente" options={["Ana", "Bia"]} />
        <AccessPill
          label="Nível"
          options={[
            { label: "Ler", tone: "read", value: "read" },
            { label: "Mudar", tone: "write", value: "write" },
          ]}
          value="read"
          onChange={vi.fn<() => void>()}
        />
        <button
          type="button"
          onClick={() => {
            void confirmDialog({ confirm: "Mandar", title: "Mandar?" });
          }}
        >
          Mandar a fonte
        </button>
      </Modal>
    )
  );
}

describe("the Esc that closed something in a window, still held", () => {
  const OVER = [
    {
      isOpen: isListOpen,
      named: "a list",
      open: async (): Promise<void> => {
        await focus(list("Agente"));
        await tap("Enter");
      },
    },
    {
      isOpen: isLevelOpen,
      named: "the menu of a level",
      open: async (): Promise<void> => {
        await focus(document.querySelector(".pill-pick__btn")!);
        await tap(" ");
      },
    },
    {
      isOpen: isLevelOpen,
      named: "the menu of a level, with the focus on one",
      open: async (): Promise<void> => {
        await focus(document.querySelector(".pill-pick__btn")!);
        await tap(" ");
        await focus(document.querySelector('[role="radio"]')!);
      },
    },
    {
      isOpen: () => windows().includes("Mandar?"),
      named: "a window over it",
      open: async (): Promise<void> => {
        await focus(button("Mandar a fonte"));
        await tap(" ");
      },
    },
  ];

  it.each(OVER)("closes only $named", async ({ isOpen, open }) => {
    await show(<Form />);
    await open();
    expect(isOpen()).toBeTruthy();
    await press("Escape");
    expect(isOpen()).toBeFalsy();
    expect(windows()).toStrictEqual(["Rotina"]);
    await holdOn("Escape");
    await letGo("Escape");
    expect(windows()).toStrictEqual(["Rotina"]);
    // Nor does it close what is behind the window.
    expect(behind).not.toHaveBeenCalled();
    await press("Escape");
    expect(windows()).toHaveLength(0);
    expect(behind).not.toHaveBeenCalled();
  });

  it("isn't the window's while a character is being composed", async () => {
    await show(<Form />);
    await focus(document.querySelector("input")!);
    await expect(
      hear("keydown", "Escape", { isComposing: true })
    ).resolves.toBeTruthy();
    expect(windows()).toStrictEqual(["Rotina"]);
    expect(behind).not.toHaveBeenCalled();
    await press("Escape");
    expect(windows()).toHaveLength(0);
  });
});
