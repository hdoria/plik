// A button of a sheet of the Leve that goes as it is pressed, from the keyboard:
// what comes in its place has the focus, so Tab goes on from there instead of
// starting again from the top, and an Enter still held down presses nothing.
import { parseHTML } from "linkedom";
import { act, useState } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SpecialtyChoice } from "../src/renderer/src/components/SpecialtyParts";
import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { DocFolder } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Agent, Person } from "../src/shared/types";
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

const { active, focus, press } = keyboardOf({ document, window });
let byMouse = false;
focusShows(window, () => byMouse);
const given = vi.spyOn(window.HTMLElement.prototype, "focus");

const PEOPLE: Person[] = [
  { about: "", id: "ana", name: "Ana", role: "owner" },
  { about: "", id: "bia", name: "Bia", role: "member" },
];
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  const state = (): State => ({
    ...real.getState(),
    people: PEOPLE,
    ready: true,
    you: "ana",
  });
  return {
    ...real,
    getState: state,
    useStore: <T,>(select: (s: State) => T): T => select(state()),
  };
});

const login = (id: string): VaultLogin => ({
  agents: [],
  createdAt: 1,
  id,
  origin: `https://${id}.example`,
  updatedAt: 1,
  username: "ana",
});
let logins: VaultLogin[];
// What a login waits for to be deleted.
let deleting: Promise<void>;
type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M> | Promise<Result<M>>;
};
const answers: Answers = {
  removeVaultLogin: async ({ id }) => {
    await deleting;
    logins = logins.filter((l) => l.id !== id);
  },
  saveVaultLogin: () => {
    logins = [login("novo")];
    return logins[0]!;
  },
  suggestSpecialtyTopics: () => ["Trocas", "Prazos", "Tom de voz"],
  vaultLogins: () => logins,
};
async function fakeCall<M extends Method>(
  method: M,
  ...params: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`nothing answers ${method}`);
  }
  return await Promise.resolve(answer(params[0]!));
}
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));

const { createRoot } = await import("react-dom/client");
const { SpecialtyTopics } =
  await import("../src/renderer/src/components/SpecialtyParts");
const { LeveLogins } =
  await import("../src/renderer/src/components/leve/Logins");
const { SpecializeSheet } =
  await import("../src/renderer/src/components/leve/Specialist");
const { FolderAccessSheet } =
  await import("../src/renderer/src/components/leve/team/FolderAccess");
const { InviteSheet } =
  await import("../src/renderer/src/components/leve/team/InviteSheets");
const { useNextFocus } =
  await import("../src/renderer/src/components/leve/use-next-focus");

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
const sheet = (): Element | null => document.querySelector('[role="dialog"]');
const button = (label: string): Element =>
  [...(sheet() ?? document).querySelectorAll("button")].find(
    (b) =>
      b.textContent.trim() === label || b.getAttribute("aria-label") === label
  )!;
const row = (id: string): Element =>
  [...document.querySelectorAll("button.lv-set__row")].find((b) =>
    b.textContent.includes(`${id}.example`)
  )!;
const enter = async (el: Element): Promise<void> => {
  await focus(el);
  await press("Enter");
};
const letGoOfEnter = async (): Promise<void> => {
  await doing(() => {
    active().dispatchEvent(
      Object.assign(new window.Event("keyup", { bubbles: true }), {
        key: "Enter",
      })
    );
  });
};
const click = async (el: Element): Promise<void> => {
  byMouse = true;
  await focus(el);
  await doing(() => {
    el.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const write = async (field: Element, text: string): Promise<void> => {
  // linkedom gives a field without a type none, and React hears only a text one.
  if (!field.hasAttribute("type")) {
    field.setAttribute("type", "text");
  }
  await doing(() => {
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  setLang("pt");
  byMouse = false;
  deleting = Promise.resolve();
  logins = [login("um"), login("dois"), login("tres")];
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await letGoOfEnter();
  await doing(() => {
    root.unmount();
  });
  await focus(undefined);
});

const stay = (): void => {
  /* Nothing closes it. */
};

const del = (): Element => button(L("ui.leve.logins.delete"));
const sure = (): Element => button(L("ui.leve.logins.deleteIt"));
const no = (): Element => button(L("ui.leve.logins.no"));
const open = async (id: string): Promise<void> => {
  await show(<LeveLogins />);
  await enter(row(id));
  await letGoOfEnter();
};

describe("a login being deleted", () => {
  it("asks with the focus on the answer that deletes nothing", async () => {
    await open("dois");
    await enter(del());
    expect(active()).toBe(no());
    await press("Tab");
    expect(active()).toBe(button(L("ui.leve.logins.cancel")));
  });

  it("goes back to where it was asked after that answer", async () => {
    await open("dois");
    await enter(del());
    await letGoOfEnter();
    await press("Enter");
    expect(sure()).toBeUndefined();
    expect(active()).toBe(del());
  });

  it("isn't answered, nor asked again, by an Enter still held down", async () => {
    await open("dois");
    await enter(del());
    await press("Enter", { repeat: true });
    expect(active()).toBe(no());
    await letGoOfEnter();
    await press("Enter");
    await press("Enter", { repeat: true });
    expect(active()).toBe(del());
  });

  it("keeps the focus while it waits, and when it can't be deleted", async () => {
    let refuse = stay;
    deleting = new Promise((_resolve, reject) => {
      refuse = () => {
        reject(new Error("Sem resposta"));
      };
    });
    await open("dois");
    await enter(del());
    await press("Tab", { shiftKey: true });
    const asked = sure();
    expect(active()).toBe(asked);
    await press("Enter");
    expect(asked.getAttribute("aria-disabled")).toBe("true");
    expect(active()).toBe(asked);
    await doing(refuse);
    expect(sheet()!.textContent).toContain("Sem resposta");
    expect(asked.getAttribute("aria-disabled")).toBe("false");
    expect(active()).toBe(asked);
  });

  it("is deleted once, however many times it is asked while it waits", async () => {
    const removes = vi.spyOn(answers, "removeVaultLogin");
    let answer = stay;
    deleting = new Promise((resolve) => {
      answer = resolve;
    });
    await open("dois");
    await enter(del());
    await enter(sure());
    await enter(sure());
    expect(removes).toHaveBeenCalledOnce();
    await doing(answer);
    removes.mockRestore();
  });

  it.each([
    { id: "um", gets: () => row("dois"), where: "the one after it" },
    { id: "dois", gets: () => row("tres"), where: "the one after it" },
    { id: "tres", gets: () => row("dois"), where: "the one before it" },
  ])("gives the focus to $where once $id is gone", async ({ id, gets }) => {
    await open(id);
    await enter(del());
    await enter(sure());
    expect(sheet()).toBeNull();
    expect(row(id)).toBeUndefined();
    expect(active()).toBe(gets());
  });

  it("doesn't open the next one with the Enter that deleted it", async () => {
    await open("um");
    await enter(del());
    await letGoOfEnter();
    await enter(sure());
    await press("Enter", { repeat: true });
    expect(sheet()).toBeNull();
    await letGoOfEnter();
    await press("Enter");
    expect(sheet()!.textContent).toContain("dois.example");
  });

  it("leaves the page where it is for the mouse", async () => {
    await show(<LeveLogins />);
    await click(row("um"));
    await click(del());
    given.mockClear();
    await click(sure());
    expect(active()).toBe(row("dois"));
    expect(given).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it("says there is none left once the only one is gone", async () => {
    logins = [login("um")];
    await open("um");
    await enter(del());
    await enter(sure());
    expect(active().textContent).toBe(L("ui.leve.logins.noSavedLoginsYet"));
    await press("Tab");
    expect(active()).toBe(button(L("ui.leve.logins.keepALogin")));
  });
});

describe("the first login being kept", () => {
  it("gives the focus to the button that keeps another", async () => {
    logins = [];
    await show(<LeveLogins />);
    const first = button(L("ui.leve.logins.keepALogin"));
    await enter(first);
    const [site, username, password] = sheet()!.querySelectorAll("input");
    await write(site!, "novo.example");
    await write(username!, "ana");
    await write(password!, "senha de teste");
    await doing(() => {
      sheet()!.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(sheet()).toBeNull();
    expect(first.isConnected).toBeFalsy();
    expect(active()).toBe(button(L("ui.leve.logins.keepALogin")));
  });
});

const change = (): Element => button(L("ui.leve.team.inviteSheets.change"));
const all = (): Element => button(L("ui.leve.team.peopleAccess.everything"));
const some = (): Element =>
  button(L("ui.leve.team.peopleAccess.onlyWhatIPick"));
describe("what someone invited will see", () => {
  beforeEach(async () => {
    await show(<InviteSheet onClose={stay} onMade={stay} />);
  });

  it("opens with the focus on the choice it has", async () => {
    await enter(change());
    expect(all().getAttribute("aria-checked")).toBe("true");
    expect(active()).toBe(all());
  });

  it("keeps the focus on what is picked, and goes on from there", async () => {
    await enter(change());
    await press("ArrowRight");
    expect(some().getAttribute("aria-checked")).toBe("true");
    expect(active()).toBe(some());
    await press("Tab");
    expect(active()).toBe(button(L("ui.leve.team.inviteSheets.notNow")));
    await press("Tab", { shiftKey: true });
    expect(active()).toBe(some());
  });

  it("picks nothing with an Enter still held down", async () => {
    await enter(change());
    const held = await press("Enter", { repeat: true });
    expect(held).toBeTruthy();
    expect(active()).toBe(all());
  });
});

const folder = (id: string, more: Partial<DocFolder>): DocFolder => ({
  access: { ...noAccess(), everyone: "view" },
  createdAt: 1,
  createdBy: "ana",
  id,
  name: id,
  needsApproval: false,
  parentId: null,
  privateTo: null,
  rule: "",
  ...more,
});

describe("a folder that follows the one above again", () => {
  it("has the focus on the words that say so", async () => {
    const above = folder("Financeiro", {});
    const inside = folder("Notas", { access: noAccess(), parentId: above.id });
    await show(
      <FolderAccessSheet
        folder={inside}
        folders={[above, inside]}
        onClose={stay}
      />
    );
    await enter(
      button(L("ui.leve.team.folderAccess.followNameAgain", { name: above.id }))
    );
    expect(active().textContent).toBe(
      L("ui.leve.team.folderAccess.todayItFollowsTheFolderAbove", {
        name: above.id,
      })
    );
    await press("Tab");
    expect(active().getAttribute("role")).toBe("radio");
  });
});

const AGENT: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "caio",
  id: "caio",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Caio",
  role: "Atendimento",
  used: 0,
};
const x = (name: string): Element =>
  button(L("ui.specialty.removeName", { name }));

// Two files may have the same name.
function Files(): ReactNode {
  const [choice, setChoice] = useState<SpecialtyChoice>({
    area: "",
    files: ["a", "b", "b", "c"].map((name) => ({ data: "", name })),
    sources: [],
    topics: [],
  });
  return <SpecialtyTopics value={choice} onChange={setChoice} />;
}

describe("a topic taken out of what a colleague will study", () => {
  it("gives the focus to the file after it", async () => {
    await show(<Files />);
    await enter(x("a"));
    expect(active()).toBe(x("b").parentElement);
    await enter(x("c"));
    expect(active().textContent).toContain("b");
  });

  it("gives the focus to the one after it", async () => {
    await show(<SpecializeSheet agent={AGENT} onClose={stay} />);
    // Leaving the subject asks for its topics.
    await press("Tab");
    await enter(x("Trocas"));
    expect(active()).toBe(x("Prazos").parentElement);
    await press("Enter", { repeat: true });
    expect(x("Prazos")).toBeDefined();
    await press("Tab");
    expect(active()).toBe(x("Prazos"));
    await enter(x("Tom de voz"));
    expect(active().textContent).toBe(L("ui.specialty.yourCase"));
  });
});

// Drawn one step after the other.
function Steps({ step }: { step: "one" | "none" | "two" }): ReactNode {
  const next = useNextFocus();
  return (
    <>
      {step === "one" && (
        <button ref={next} type="button">
          um
        </button>
      )}
      <button type="button">outro</button>
      {step === "two" && (
        <button ref={next} type="button">
          dois
        </button>
      )}
    </>
  );
}

describe("the focus of a button that goes", () => {
  it("waits for what comes in its place", async () => {
    await show(<Steps step="one" />);
    await focus(button("um"));
    await show(<Steps step="none" />);
    expect(active()).toBe(document.body);
    await show(<Steps step="two" />);
    expect(active()).toBe(button("dois"));
  });

  it("isn't taken from who went elsewhere meanwhile", async () => {
    await show(<Steps step="one" />);
    await focus(button("um"));
    await show(<Steps step="none" />);
    await focus(button("outro"));
    await show(<Steps step="two" />);
    expect(active()).toBe(button("outro"));
  });

  it("isn't given to anything when it wasn't there", async () => {
    await show(<Steps step="one" />);
    await show(<Steps step="two" />);
    expect(active()).toBe(document.body);
  });

  it("scrolls to what takes it from the keyboard", async () => {
    await show(<InviteSheet onClose={stay} onMade={stay} />);
    given.mockClear();
    await enter(button(L("ui.leve.team.inviteSheets.change")));
    expect(given.mock.calls).toStrictEqual([
      [{ focusVisible: true, preventScroll: false }],
    ]);
  });

  it("leaves the page where it is for the mouse", async () => {
    await show(<InviteSheet onClose={stay} onMade={stay} />);
    given.mockClear();
    await click(button(L("ui.leve.team.inviteSheets.change")));
    expect(active().getAttribute("role")).toBe("radio");
    expect(given.mock.calls).toStrictEqual([
      [{ focusVisible: false, preventScroll: true }],
    ]);
  });
});
