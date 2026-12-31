// Enter held down as a window of the whole app opens, closes or goes on to its
// next step. The browser repeats it, and each repeat presses the button that has
// the focus by then, or sends the form of the field that has it: the window would
// answer for the person. A list to search and a menu take the focus as they open
// too: there it picks the first one. The sheets of the Leve are in
// leve-sheet-focus-ui.
import { parseHTML } from "linkedom";
import { act, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Connector, LocalSkill, WikiPageInfo } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";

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
Object.assign(window, { innerHeight: 800, innerWidth: 1280, tucano: {} });
Object.assign(document, { oninput: null });

// linkedom keeps no focus: what has it here, as in a browser.
const TAKES = "a[href], button, input, select, textarea, [tabindex]";
let focused: Element | undefined;
const focusOn = (el: Element): void => {
  if (el.matches(TAKES) && !el.hasAttribute("disabled")) {
    focused = el;
  }
};
Object.assign(window.HTMLElement.prototype, {
  focus(this: HTMLElement) {
    focusOn(this);
  },
  scrollIntoView: vi.fn<() => void>(),
});
const active = (): Element =>
  focused?.isConnected === true && !focused.hasAttribute("disabled")
    ? focused
    : document.body;
Object.defineProperty(document, "activeElement", { get: active });
focusShows(window);

type Answers = { [M in Method]?: () => Result<M> };
const skill = (name: string): LocalSkill => ({
  bodyLength: 10,
  description: "",
  files: [],
  name,
  origin: "Claude Code",
  scripts: false,
  source: `/skills/${name}/SKILL.md`,
});
const answers: Answers = {
  disconnectMyAccount: () => {
    /* It is off. */
  },
  localSkills: () => ["planilha", "resumo", "revisao"].map(skill),
};
const asked = vi.fn<(method: Method, params: unknown) => void>();
async function fakeCall<M extends Method>(
  method: M,
  ...params: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  asked(method, params[0]);
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`nothing answers ${method}`);
  }
  return await Promise.resolve(answer());
}
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));

const { createRoot } = await import("react-dom/client");
const { confirmDialog, ContextMenu, Dialogs } =
  await import("../src/renderer/src/components/Dialogs");
const { NameDialog } =
  await import("../src/renderer/src/components/docs/doc-ui");
const { MyServiceRow } =
  await import("../src/renderer/src/components/leve/Services");
const { Sheet } = await import("../src/renderer/src/components/leve/team/bits");
const { Modal } = await import("../src/renderer/src/components/Modal");
const { AddFromTerminal } =
  await import("../src/renderer/src/components/skills/SkillImport");
const { WikiSearch } = await import("../src/renderer/src/components/Wiki");
const { WorkspaceMenu } =
  await import("../src/renderer/src/components/Workspaces");
const { getState, navigate, openDialog } =
  await import("../src/renderer/src/store");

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
const dialogs = (): Element[] => [
  ...document.querySelectorAll('[role="dialog"]'),
];
const titles = (): (string | null)[] =>
  dialogs().map((one) => one.getAttribute("aria-label"));
const button = (label: string): Element =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === label
  )!;
const field = (): Element => document.querySelector("input, textarea")!;

interface Held {
  isComposing?: boolean;
  repeat?: boolean;
}
const keyEvent = (type: string, name: string, held: Held = {}): Event =>
  Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), {
    key: name,
    ...held,
  });
const hear = async (event: Event, on: EventTarget = window): Promise<void> => {
  await doing(() => {
    on.dispatchEvent(event);
  });
};
const submit = async (from: Element): Promise<void> => {
  await hear(
    new window.Event("submit", { bubbles: true, cancelable: true }),
    from.closest("form")!
  );
};
// Enter, and what a browser does with it when the page doesn't refuse it. The
// window hears it first and may keep it from the page. What has the focus hears
// it next, also when it is refused, then is pressed, a button, or sends the form
// it is in, a field. Whether the page let it act.
const enter = async (held: Held = {}): Promise<boolean> => {
  const event = keyEvent("keydown", "Enter", held);
  const kept = vi.spyOn(event, "stopPropagation");
  await hear(event);
  if (kept.mock.calls.length > 0) {
    return false;
  }
  const heard = keyEvent("keydown", "Enter", held);
  await hear(heard, active());
  if (event.defaultPrevented || heard.defaultPrevented) {
    return false;
  }
  const here = active();
  if (here.matches("button")) {
    await hear(new window.Event("click", { bubbles: true }), here);
  }
  if (here.matches('form input, form button[type="submit"]')) {
    await submit(here);
  }
  return true;
};
// An odd number of times: a window that closed and opened again would look as if
// nothing had happened.
const holdOn = async (): Promise<void> => {
  await enter({ repeat: true });
  await enter({ repeat: true });
  await enter({ repeat: true });
};
const write = async (into: Element, text: string): Promise<void> => {
  await doing(() => {
    // linkedom gives a field without a type none, and React hears only a text one.
    into.setAttribute("type", "text");
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(into, text);
    into.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const letGo = async (): Promise<void> => {
  await hear(keyEvent("keyup", "Enter"));
};
const pressOn = async (label: string): Promise<void> => {
  focusOn(button(label));
  await enter();
};

beforeEach(() => {
  setLang("pt");
  focused = undefined;
  asked.mockClear();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await letGo();
  await doing(() => {
    root.unmount();
  });
});

const stay = (): void => {
  /* Nothing closes it. */
};

// A page with a button that opens something, and the questions of the app over it.
function Page({
  children,
  label = "abre",
  onOpen,
}: {
  children?: (close: () => void) => ReactNode;
  label?: string;
  onOpen?: () => void;
}): ReactNode {
  const [on, setOn] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOn(true);
          onOpen?.();
        }}
      >
        {label}
      </button>
      {on &&
        children?.(() => {
          setOn(false);
        })}
    </>
  );
}

const inApp = (page: ReactNode): ReactNode => (
  <>
    {page}
    <Dialogs />
  </>
);

const QUESTION = { confirm: "Mandar", title: "Mandar a fonte?" };

describe("a window with nothing that asks for the focus", () => {
  beforeEach(async () => {
    await show(
      <Page>
        {(close) => (
          <Modal title="Atalhos" onClose={close}>
            <p>Teclas</p>
          </Modal>
        )}
      </Page>
    );
    await pressOn("abre");
  });

  it("stays open while the Enter that opened it is held down", async () => {
    const [opened] = dialogs();
    expect(active()).toBe(opened!.querySelector("button"));
    await holdOn();
    expect(dialogs()).toStrictEqual([opened]);
    await letGo();
    await enter();
    expect(dialogs()).toHaveLength(0);
  });

  it("stays closed while the Enter that closed it is held down", async () => {
    await letGo();
    await enter();
    expect(dialogs()).toHaveLength(0);
    expect(active()).toBe(button("abre"));
    await holdOn();
    expect(dialogs()).toHaveLength(0);
    await letGo();
    await enter();
    expect(dialogs()).toHaveLength(1);
  });
});

describe("a question", () => {
  const said = vi.fn<(ok: boolean) => void>();
  beforeEach(() => {
    said.mockClear();
  });
  afterEach(async () => {
    // One left open would be answered by the next test's.
    await hear(keyEvent("keydown", "Escape"));
  });
  const answered = async (title = QUESTION.title): Promise<void> => {
    said(await confirmDialog({ ...QUESTION, title }));
  };
  const ask = (): void => {
    void answered();
  };

  it("isn't answered by the Enter that asked it, still held down", async () => {
    await show(inApp(<Page onOpen={ask} />));
    await pressOn("abre");
    expect(active()).toBe(button("Mandar"));
    await holdOn();
    expect(titles()).toStrictEqual([QUESTION.title]);
    expect(said).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(said).toHaveBeenCalledExactlyOnceWith(true);
    // Nor does the one that answered it ask it again.
    await holdOn();
    expect(dialogs()).toHaveLength(0);
    expect(active()).toBe(button("abre"));
  });

  it("isn't answered when it comes only once the server answers", async () => {
    let answer = stay;
    const server = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const askLater = async (): Promise<void> => {
      await server;
      await answered();
    };
    await show(
      inApp(
        <Page
          onOpen={() => {
            void askLater();
          }}
        />
      )
    );
    await pressOn("abre");
    expect(dialogs()).toHaveLength(0);
    await doing(answer);
    expect(titles()).toStrictEqual([QUESTION.title]);
    await holdOn();
    expect(said).not.toHaveBeenCalled();
  });

  it.each([
    { next: "Mandar a outra fonte?", which: "another one" },
    { next: QUESTION.title, which: "the same one" },
  ])(
    "isn't answered by the Enter that answered the one before: $which",
    async ({ next }) => {
      const askBoth = async (): Promise<void> => {
        await confirmDialog(QUESTION);
        await answered(next);
      };
      await show(
        inApp(
          <Page
            onOpen={() => {
              void askBoth();
            }}
          />
        )
      );
      await pressOn("abre");
      await letGo();
      await enter();
      expect(titles()).toStrictEqual([next]);
      await holdOn();
      expect(said).not.toHaveBeenCalled();
      await letGo();
      await enter();
      expect(said).toHaveBeenCalledExactlyOnceWith(true);
      expect(dialogs()).toHaveLength(0);
      expect(active()).toBe(button("abre"));
    }
  );

  it("isn't answered when it takes the place of the same one", async () => {
    await show(inApp(<Page onOpen={ask} />));
    await pressOn("abre");
    await letGo();
    // Pressed as something else asks it again, before it acts.
    await hear(keyEvent("keydown", "Enter"));
    await doing(ask);
    expect(said).toHaveBeenCalledExactlyOnceWith(false);
    await holdOn();
    expect(titles()).toStrictEqual([QUESTION.title]);
    expect(said).toHaveBeenCalledOnce();
  });

  const TYPED = { ...QUESTION, danger: true, typeToConfirm: "Bia" };

  it("isn't answered with the name typed in the same one before", async () => {
    const askBoth = async (): Promise<void> => {
      await confirmDialog(TYPED);
      said(await confirmDialog(TYPED));
    };
    await show(
      inApp(
        <Page
          onOpen={() => {
            void askBoth();
          }}
        />
      )
    );
    await pressOn("abre");
    await letGo();
    await write(field(), "bia");
    await enter();
    await holdOn();
    expect(titles()).toStrictEqual([QUESTION.title]);
    expect(field().getAttribute("value")).toBeFalsy();
    await letGo();
    await enter();
    expect(said).not.toHaveBeenCalled();
  });

  it("isn't answered with the name typed in the one it replaces", async () => {
    const askToDelete = async (): Promise<void> => {
      said(await confirmDialog(TYPED));
    };
    const again = (): void => {
      void askToDelete();
    };
    await show(inApp(<Page onOpen={again} />));
    await pressOn("abre");
    await letGo();
    await write(field(), "bia");
    expect(button("Mandar").hasAttribute("disabled")).toBeFalsy();
    await doing(again);
    expect(said).toHaveBeenCalledExactlyOnceWith(false);
    expect(button("Mandar").hasAttribute("disabled")).toBeTruthy();
    await enter();
    expect(said).toHaveBeenCalledOnce();
  });

  it("is the only one that hears it over a window", async () => {
    await show(
      inApp(
        <Page>
          {(close) => (
            <Modal title="Conta" onClose={close}>
              <Page label="desligar" onOpen={ask} />
            </Modal>
          )}
        </Page>
      )
    );
    await pressOn("abre");
    await letGo();
    await pressOn("desligar");
    await holdOn();
    expect(titles()).toStrictEqual(["Conta", QUESTION.title]);
    expect(said).not.toHaveBeenCalled();
    await letGo();
    await enter();
    await holdOn();
    expect(titles()).toStrictEqual(["Conta"]);
    expect(said).toHaveBeenCalledOnce();
    expect(active()).toBe(button("desligar"));
  });

  it("is the only one that hears it over a sheet of the Leve", async () => {
    await show(
      inApp(
        <Page>
          {(close) => (
            <Sheet title="Conta" onClose={close}>
              <Page label="desligar" onOpen={ask} />
            </Sheet>
          )}
        </Page>
      )
    );
    await pressOn("abre");
    await letGo();
    await pressOn("desligar");
    await holdOn();
    expect(dialogs()).toHaveLength(2);
    expect(said).not.toHaveBeenCalled();
    await letGo();
    await enter();
    await holdOn();
    expect(dialogs()).toHaveLength(1);
    expect(said).toHaveBeenCalledOnce();
    expect(active()).toBe(button("desligar"));
  });
});

describe("one's own account on a service, in the Leve", () => {
  const LINKED: Connector = {
    auth: "oauth",
    id: "s1",
    kind: "remote",
    mine: { status: "connected" },
    name: "Agenda",
    people: [],
    scope: "person",
    status: "disconnected",
    tools: [],
    url: "https://agenda.example/mcp",
  };

  it("stays linked until Enter is pressed again", async () => {
    await show(inApp(<MyServiceRow c={LINKED} />));
    await pressOn(L("ui.leve.services.disconnect"));
    expect(dialogs()).toHaveLength(1);
    await holdOn();
    expect(dialogs()).toHaveLength(1);
    expect(asked).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(dialogs()).toHaveLength(0);
    expect(asked).toHaveBeenCalledExactlyOnceWith("disconnectMyAccount", {
      id: LINKED.id,
    });
  });
});

describe("a form that opens ready to send", () => {
  const sends = vi.fn<(name: string) => void>();
  beforeEach(() => {
    sends.mockClear();
  });

  it("isn't sent by the Enter that opened it, still held down", async () => {
    await show(
      <Page>
        {(close) => (
          <NameDialog
            confirm="Renomear"
            initial="Contrato"
            label="Nome"
            title="Renomear o arquivo"
            onClose={close}
            onSubmit={async (name) => {
              sends(name);
              await Promise.resolve();
            }}
          />
        )}
      </Page>
    );
    await pressOn("abre");
    expect(active()).toBe(field());
    await holdOn();
    expect(sends).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(sends).toHaveBeenCalledExactlyOnceWith("Contrato");
    // Nor does the one that sent it open it again.
    await holdOn();
    expect(dialogs()).toHaveLength(0);
    expect(active()).toBe(button("abre"));
  });

  it("isn't sent by a field that hears Enter by itself", async () => {
    await show(
      <Page>
        {(close) => (
          <Modal title="Nome do papel" onClose={close}>
            <input
              autoFocus
              onKeyDown={(event) => {
                sends(event.key);
              }}
            />
          </Modal>
        )}
      </Page>
    );
    await pressOn("abre");
    await holdOn();
    expect(sends).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(sends).toHaveBeenCalledExactlyOnceWith("Enter");
  });
});

// A window that goes from one step to the next with the same button, and has one
// that opens a field already filled in.
function Steps({ onSend }: { onSend: () => void }): ReactNode {
  const [step, setStep] = useState(1);
  const [opened, setOpened] = useState(false);
  return (
    <Modal title={`Passo ${String(step)}`} onClose={stay}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        <button
          type="button"
          onClick={() => {
            setStep(step + 1);
          }}
        >
          Avançar
        </button>
        {opened ? (
          <input autoFocus defaultValue="bia" />
        ) : (
          <button
            type="button"
            onClick={() => {
              setOpened(true);
            }}
          >
            Mudar
          </button>
        )}
      </form>
    </Modal>
  );
}

describe("a window of many steps", () => {
  const sends = vi.fn<() => void>();
  beforeEach(async () => {
    sends.mockClear();
    await show(<Steps onSend={sends} />);
  });

  it("goes on one step at each press, however long it is held", async () => {
    await pressOn("Avançar");
    await holdOn();
    expect(titles()).toStrictEqual(["Passo 2"]);
    await letGo();
    await enter();
    expect(titles()).toStrictEqual(["Passo 3"]);
  });

  it("isn't sent by the Enter that opened one of its fields", async () => {
    await pressOn("Mudar");
    expect(active()).toBe(field());
    await holdOn();
    expect(sends).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(sends).toHaveBeenCalledOnce();
  });
});

// Hears a held Enter as the window gets to the page, with the focus already in
// it: when it opens once the server answers, the browser may draw it, and repeat
// the key, before React runs its other effects.
function HeldAsItOpens({
  heard,
}: {
  heard: (acts: boolean) => void;
}): ReactNode {
  useLayoutEffect(() => {
    const event = keyEvent("keydown", "Enter", { repeat: true });
    window.dispatchEvent(event);
    heard(!event.defaultPrevented);
  }, [heard]);
  return (
    <Modal title="Pergunta" onClose={stay}>
      <button autoFocus type="button">
        Sim
      </button>
    </Modal>
  );
}

describe("enter in a window", () => {
  it("is refused from the moment the window has the focus", async () => {
    const heard = vi.fn<(acts: boolean) => void>();
    await show(<HeldAsItOpens heard={heard} />);
    expect(heard).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("goes on writing lines in a longer text, pressed there", async () => {
    await show(
      <Page>
        {(close) => (
          <Modal title="Comentário" onClose={close}>
            <textarea autoFocus />
          </Modal>
        )}
      </Page>
    );
    await pressOn("abre");
    await expect(enter({ repeat: true })).resolves.toBeFalsy();
    await letGo();
    await expect(enter()).resolves.toBeTruthy();
    await expect(enter({ repeat: true })).resolves.toBeTruthy();
  });

  it("does nothing in a field, held down since another program", async () => {
    await show(
      <Modal title="Nome" onClose={stay}>
        <input autoFocus />
      </Modal>
    );
    await expect(enter()).resolves.toBeTruthy();
    await letGo();
    // Pressed there, it brought this one to the front, still held down.
    await expect(enter({ repeat: true })).resolves.toBeFalsy();
    await expect(enter()).resolves.toBeTruthy();
  });

  it.each([
    { how: "as Enter", name: "Enter" },
    { how: "without its name", name: "Process" },
  ])("is left to who composes a character, heard $how", async ({ name }) => {
    await show(
      <Modal title="Nome" onClose={stay}>
        <button type="button">Limpar</button>
        <input autoFocus />
      </Modal>
    );
    const composing = keyEvent("keydown", name, { isComposing: true });
    await hear(composing);
    expect(composing.defaultPrevented).toBeFalsy();
    await expect(enter({ repeat: true })).resolves.toBeTruthy();
  });

  it("is the page's again once the window is closed and it is let go", async () => {
    await show(
      <Page>
        {(close) => (
          <Modal title="Atalhos" onClose={close}>
            <p>Teclas</p>
          </Modal>
        )}
      </Page>
    );
    await pressOn("abre");
    await letGo();
    await enter();
    await letGo();
    expect(dialogs()).toHaveLength(0);
    focused = undefined;
    await expect(enter({ repeat: true })).resolves.toBeTruthy();
  });
});

const PAGES: WikiPageInfo[] = ["Marcos", "Preços", "Viagem"].map(
  (title, i) => ({
    kind: "Assunto",
    summary: "",
    title,
    updatedAt: 9 - i,
    updatedBy: "ana",
  })
);
const viewed = (): string | undefined => {
  const { view } = getState();
  return view?.kind === "wiki" ? view.title : view?.kind;
};

// Each opens with the focus in its field and something already in the list.
const LISTS = [
  {
    marked: () => field().getAttribute("aria-activedescendant"),
    name: "Go to",
    page: inApp(
      <Page
        onOpen={() => {
          openDialog({ kind: "search" });
        }}
      />
    ),
    picked: () => {
      const { dialog } = getState();
      return dialog?.kind === "search" ? undefined : dialog?.kind;
    },
    picks: "new-channel",
    third: "hit-2",
  },
  {
    marked: () => document.querySelector(".is-on b")?.textContent,
    name: "the search of the wiki",
    page: (
      <Page>{(close) => <WikiSearch pages={PAGES} onClose={close} />}</Page>
    ),
    picked: viewed,
    picks: "Marcos",
    third: "Viagem",
  },
  {
    marked: () => document.querySelector(".is-at strong")?.textContent,
    name: "the skills of the computer",
    page: <Page>{(close) => <AddFromTerminal onClose={close} />}</Page>,
    picked: () =>
      document.querySelector('[aria-checked="true"] strong')?.textContent,
    picks: "planilha",
    third: "revisao",
  },
];

describe.each(LISTS)("$name", ({ marked, page, picked, picks, third }) => {
  beforeEach(async () => {
    navigate({ kind: "board" });
    await show(page);
    await pressOn("abre");
  });
  afterEach(async () => {
    await doing(() => {
      openDialog(null);
    });
  });
  const before = picked === viewed ? "board" : undefined;

  it("picks nothing with the Enter that opened it, still held", async () => {
    expect(active()).toBe(field());
    await holdOn();
    expect(picked()).toBe(before);
    await letGo();
    await enter();
    expect(picked()).toBe(picks);
  });

  it("goes on down the list while an arrow is held", async () => {
    await letGo();
    const first = marked();
    await hear(keyEvent("keydown", "ArrowDown"), active());
    await hear(keyEvent("keydown", "ArrowDown", { repeat: true }), active());
    expect(marked()).toBe(third);
    await hear(keyEvent("keydown", "ArrowUp"), active());
    await hear(keyEvent("keydown", "ArrowUp", { repeat: true }), active());
    expect(marked()).toBe(first);
  });

  it("leaves its keys to a character being composed", async () => {
    await letGo();
    const first = marked();
    await hear(
      keyEvent("keydown", "ArrowDown", { isComposing: true }),
      active()
    );
    expect(marked()).toBe(first);
    // The one that ends it, and goes on without saying so.
    await enter({ isComposing: true });
    await holdOn();
    expect(picked()).toBe(before);
    await hear(keyEvent("keydown", "Escape", { isComposing: true }), active());
    expect(active()).toBe(field());
    await letGo();
    await enter();
    expect(picked()).toBe(picks);
  });
});

describe("a search that was picked from", () => {
  it("isn't opened again by the same Enter, still held", async () => {
    const opens = vi.fn<() => void>(() => {
      openDialog({ kind: "search" });
    });
    await show(inApp(<Page onOpen={opens} />));
    await pressOn("abre");
    await letGo();
    await write(field(), L("ui.dialogs.routines"));
    await enter();
    expect(viewed()).toBe("routines");
    expect(active()).toBe(button("abre"));
    await holdOn();
    expect(opens).toHaveBeenCalledOnce();
    await letGo();
    await enter();
    expect(opens).toHaveBeenCalledTimes(2);
    await doing(() => {
      openDialog(null);
    });
  });

  it("isn't opened again in the wiki by the Enter that picked, nor by the rest of it", async () => {
    await show(
      <Page>{(close) => <WikiSearch pages={PAGES} onClose={close} />}</Page>
    );
    await pressOn("abre");
    await letGo();
    await enter();
    expect(viewed()).toBe("Marcos");
    expect(active()).toBe(button("abre"));
    await holdOn();
    expect(document.querySelector("input")).toBeNull();
    await letGo();
    await enter();
    expect(active()).toBe(field());
  });

  it("ticks a skill once, however long Enter is held", async () => {
    await show(<Page>{() => <AddFromTerminal onClose={stay} />}</Page>);
    await pressOn("abre");
    await letGo();
    await enter();
    await holdOn();
    expect(
      document.querySelectorAll('[role="checkbox"][aria-checked="true"]')
    ).toHaveLength(1);
  });
});

const wikiSearch = (pages: WikiPageInfo[]): ReactNode => (
  <Page>{(close) => <WikiSearch pages={pages} onClose={close} />}</Page>
);
const openWikiSearch = async (pages: WikiPageInfo[]): Promise<void> => {
  navigate({ kind: "board" });
  await show(wikiSearch(pages));
  await pressOn("abre");
  await letGo();
};
const markedPage = (): string | undefined =>
  document.querySelector(".is-on b")?.textContent;
const goDown = async (): Promise<void> => {
  await hear(keyEvent("keydown", "ArrowDown"), active());
};

// It opens with the pages the wiki has by then: none, until they come.
describe("the search of the wiki, by its keys", () => {
  it("stays open for an Enter before the pages come, and opens the first one with the next", async () => {
    await openWikiSearch([]);
    await goDown();
    await enter();
    expect(active()).toBe(field());
    // That Enter is still held as they come: nobody saw them yet.
    await show(wikiSearch(PAGES));
    await holdOn();
    expect(viewed()).toBe("board");
    expect(markedPage()).toBe("Marcos");
    await letGo();
    await enter();
    expect(viewed()).toBe("Marcos");
    expect(document.querySelector("input")).toBeNull();
  });

  it("begins the page typed before the pages come", async () => {
    await openWikiSearch([]);
    await write(field(), " Colheita ");
    await enter();
    expect(getState().view).toStrictEqual({
      edit: true,
      kind: "wiki",
      title: "Colheita",
    });
    expect(document.querySelector("input")).toBeNull();
  });

  it("stops at the last page with nothing typed, and opens it", async () => {
    await openWikiSearch(PAGES.slice(0, 2));
    await goDown();
    await goDown();
    expect(markedPage()).toBe("Preços");
    await enter();
    expect(viewed()).toBe("Preços");
  });

  it.each([
    { does: "opens it", goesUp: false, opens: "Preços" },
    { does: "goes up from it", goesUp: true, opens: "Marcos" },
  ])(
    "marks the last page left as the list gets shorter, and $does",
    async ({ goesUp, opens }) => {
      await openWikiSearch(PAGES);
      await goDown();
      await goDown();
      expect(markedPage()).toBe("Viagem");
      await show(wikiSearch(PAGES.slice(0, 2)));
      expect(markedPage()).toBe("Preços");
      if (goesUp) {
        await hear(keyEvent("keydown", "ArrowUp"), active());
      }
      await enter();
      expect(viewed()).toBe(opens);
    }
  );

  it("opens the page found by what was typed", async () => {
    await openWikiSearch(PAGES);
    await write(field(), "via");
    await enter();
    expect(getState().view).toStrictEqual({ kind: "wiki", title: "Viagem" });
  });

  it("goes past the pages to the new one with something typed, and back to the first once it is cleared", async () => {
    await openWikiSearch(PAGES);
    await write(field(), "mar");
    expect(markedPage()).toBe("Marcos");
    await goDown();
    await goDown();
    expect(markedPage()).toBe(L("ui.wiki.writeQ", { q: "mar" }));
    await write(field(), "");
    expect(markedPage()).toBe("Marcos");
    await enter();
    expect(viewed()).toBe("Marcos");
  });
});

// A page with a menu, which stays there while it is closed. With `from`, the
// focus goes into it, and back as it closes. Its button closes it too.
function MenuPage({
  keepsFocus = false,
  onPick,
}: {
  keepsFocus?: boolean;
  onPick: (label: string) => void;
}): ReactNode {
  const [menu, setMenu] =
    useState<Parameters<typeof ContextMenu>[0]["menu"]>(null);
  return (
    <>
      <input
        onKeyDown={(event) => {
          onPick(`${event.key} in the field`);
        }}
      />
      <button
        type="button"
        onClick={(event) => {
          if (menu) {
            setMenu(null);
            return;
          }
          setMenu({
            items: ["Conversar", "Arquivar", "Excluir"].map((label) => ({
              label,
              onClick: () => {
                onPick(label);
              },
            })),
            x: 0,
            y: 0,
            ...(!keepsFocus && { from: event.currentTarget }),
          });
        }}
      >
        mais
      </button>
      <ContextMenu
        menu={menu}
        onClose={() => {
          setMenu(null);
        }}
      />
    </>
  );
}

const isMenuOpen = (): boolean =>
  document.querySelector('[role="menu"]') !== null;
const clickOn = async (label: string): Promise<void> => {
  await hear(new window.Event("click", { bubbles: true }), button(label));
};

describe("a menu", () => {
  const picks = vi.fn<(label: string) => void>();
  beforeEach(() => {
    picks.mockClear();
  });

  it("picks nothing with the Enter that opened it, still held", async () => {
    await show(<MenuPage onPick={picks} />);
    await pressOn("mais");
    expect(active()).toBe(button("Conversar"));
    await holdOn();
    expect(picks).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(picks).toHaveBeenCalledExactlyOnceWith("Conversar");
    expect(active()).toBe(button("mais"));
    // Nor does the one that picked open it again.
    await holdOn();
    expect(isMenuOpen()).toBeFalsy();
    // And so each time: it was there all along.
    await letGo();
    await enter();
    await holdOn();
    expect(isMenuOpen()).toBeTruthy();
    expect(picks).toHaveBeenCalledOnce();
  });

  it("goes on down its items while an arrow is held", async () => {
    await show(<MenuPage onPick={picks} />);
    await pressOn("mais");
    await hear(keyEvent("keydown", "ArrowDown"), active());
    await hear(keyEvent("keydown", "ArrowDown", { repeat: true }), active());
    expect(active()).toBe(button("Excluir"));
    await holdOn();
    expect(picks).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(picks).toHaveBeenCalledExactlyOnceWith("Excluir");
  });

  it("that leaves the focus on its button stays open meanwhile", async () => {
    await show(<MenuPage keepsFocus onPick={picks} />);
    await pressOn("mais");
    await holdOn();
    expect(active()).toBe(button("mais"));
    expect(isMenuOpen()).toBeTruthy();
    await letGo();
    await enter();
    expect(isMenuOpen()).toBeFalsy();
  });

  it("opened with the mouse, picks with the first Enter", async () => {
    await show(<MenuPage onPick={picks} />);
    await clickOn("mais");
    await enter();
    expect(picks).toHaveBeenCalledExactlyOnceWith("Conversar");
    expect(isMenuOpen()).toBeFalsy();
    expect(active()).toBe(button("mais"));
  });

  it("opened with the mouse, leaves the focus and Enter where they were", async () => {
    await show(<MenuPage keepsFocus onPick={picks} />);
    focusOn(field());
    await clickOn("mais");
    expect(active()).toBe(field());
    await enter();
    expect(picks).toHaveBeenCalledExactlyOnceWith("Enter in the field");
    expect(isMenuOpen()).toBeTruthy();
  });

  it("of the workspaces picks nothing with the Enter that opened it", async () => {
    await show(
      <WorkspaceMenu
        leve={{
          face: null,
          me: (close) => (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                close();
                picks("Meus ajustes");
              }}
            >
              Meus ajustes
            </button>
          ),
          who: "Ana",
        }}
      />
    );
    focusOn(document.querySelector('[aria-haspopup="menu"]')!);
    await enter();
    expect(active()).toBe(button("Meus ajustes"));
    await holdOn();
    expect(picks).not.toHaveBeenCalled();
    await letGo();
    await enter();
    expect(picks).toHaveBeenCalledExactlyOnceWith("Meus ajustes");
  });
});
