// Every AI account in one card, added from one button (AiProviders.tsx,
// AiAccountDialog.tsx): first what kind, then a subscription starts at once
// under a name of its own, with the provider's page one click away, or a key is
// typed. The rules read in one line, whole on asking, and an account asks to be
// signed in to only once its sign-in is gone. Its name changes in place. A key
// whose answer was lost is looked for on the server before anything is said.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setServed } from "../src/renderer/src/served";
import type { State } from "../src/renderer/src/store";
import type { AiAccount, AiSignIn } from "../src/shared/ai-accounts";
import type { AiConnection, AiSettings } from "../src/shared/ai-providers";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";

const { window, document } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  window,
});
// React checks for it before it listens for typing.
Object.assign(document, { oninput: null });
// linkedom keeps no focus: what was given it last, as in a browser.
const focusing = vi.fn<() => void>();
window.HTMLElement.prototype.focus = focusing;
const focused = (): unknown => focusing.mock.contexts.at(-1);

let fake: State;
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  return {
    ...real,
    getState: (): State => {
      const state = real.getState();
      return fake === undefined
        ? state
        : {
            ...state,
            aiRev: fake.aiRev,
            coreDown: fake.coreDown,
            people: fake.people,
            you: fake.you,
          };
    },
    useStore: <T,>(select: (s: State) => T): T => select(fake),
  };
});
// The server, as the page reaches it: what each method answers, and every call.
type Answers = {
  [M in Method]?: (p: unknown) => Result<M> | Promise<Result<M>>;
};
let answers: Answers = {};
const calls: { method: Method; p: unknown }[] = [];
async function fakeCall<M extends Method>(
  method: M,
  ...[p]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  calls.push({ method, p });
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`nothing answers ${method}`);
  }
  return await answer(p);
}
async function fakeTimedCall<M extends Method>(
  _timeout: number | undefined,
  method: M,
  ...args: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  return await fakeCall(method, ...args);
}
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: fakeCall,
  callWithTimeout: fakeTimedCall,
}));
vi.mock(import("../src/renderer/src/components/Modal"), () => ({
  Modal: ({ title, children }: { title: string; children: ReactNode }) => (
    <div aria-label={title} role="dialog">
      {children}
    </div>
  ),
}));
const { NoAnswer, Refused } = await import("../src/renderer/src/rpc-errors");
const { getState } = await import("../src/renderer/src/store");
const { createRoot } = await import("react-dom/client");
const { AiProvidersCard } =
  await import("../src/renderer/src/components/AiProviders");

const renata: Person = {
  about: "",
  id: "renata",
  name: "Renata Costa",
  role: "owner",
};

const account = (over: Partial<AiAccount>): AiAccount => ({
  agents: 0,
  answers: "owner",
  id: "acc-1",
  mine: true,
  name: "Claude de Renata",
  owner: "Renata Costa",
  provider: "anthropic",
  signedInAt: 1,
  signingIn: false,
  state: "ready",
  ...over,
});

const waiting = (userCode?: string): AiSignIn => ({
  attempt: "try-1",
  state: "waiting",
  url: "https://sign-in.example/page",
  ...(userCode === undefined ? {} : { userCode }),
});

// An answer the test gives when it chooses.
function later<T>(): { answer: Promise<T>; give: (value: T) => void } {
  const resolves: ((value: T) => void)[] = [];
  const answer = new Promise<T>((resolve) => {
    resolves.push(resolve);
  });
  return {
    answer,
    give: (value) => {
      for (const resolve of resolves) {
        resolve(value);
      }
    },
  };
}

let root: Root;
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const show = async (settings: Partial<AiSettings>): Promise<void> => {
  answers.aiSettings = () => ({
    accounts: [],
    connections: [],
    default: null,
    ...settings,
  });
  fake = {
    ...getState(),
    aiRev: 0,
    coreDown: false,
    people: [renata],
    ready: true,
    you: "renata",
  };
  await act(async () => {
    root.render(<AiProvidersCard />);
  });
  await settle();
};
const text = (el: Element | null = document.body): string =>
  el?.textContent ?? "";
const dialog = (): Element | null => document.querySelector('[role="dialog"]');
const button = (
  label: string,
  within: Element | null = document.body
): HTMLElement | undefined =>
  [...(within?.querySelectorAll("button") ?? [])].find((b) =>
    b.textContent?.trim().startsWith(label)
  );
const click = async (el: Element | undefined): Promise<void> => {
  expect(el).toBeDefined();
  await act(async () => {
    el?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  await settle();
};
const pressed = (label: string): void => {
  button(label, dialog())?.dispatchEvent(
    new window.Event("click", { bubbles: true })
  );
};
const type = async (into: Element | null | undefined, value: string) => {
  expect(into).toBeInstanceOf(window.HTMLInputElement);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(into, value);
    into?.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const row = (name: string): Element | null =>
  document.querySelector(`[data-account="${name}"]`);
const asked = (method: string): unknown[] =>
  calls.filter((c) => c.method === method).map((c) => c.p);
// linkedom's fields don't reach React's onChange and onKeyDown: their own
// handlers, as typing calls them.
interface Handlers {
  onChange: (e: unknown) => void;
  onKeyDown: (e: unknown) => void;
}
const takesWords = (v: unknown): v is Pick<Handlers, "onChange"> =>
  typeof v === "object" &&
  v !== null &&
  "onChange" in v &&
  typeof v.onChange === "function";
const isHandlers = (v: unknown): v is Handlers =>
  takesWords(v) && "onKeyDown" in v && typeof v.onKeyDown === "function";
const propsOf = (input: Element | null): unknown => {
  const at = input ?? {};
  const key = Object.keys(at).find((k) => k.startsWith("__reactProps"));
  return key === undefined ? undefined : Reflect.get(at, key);
};
const handlers = (input: Element | null): Handlers => {
  const props = propsOf(input);
  if (!isHandlers(props)) {
    throw new Error("no field");
  }
  return props;
};
const typeIn = async (input: Element | null, value: string): Promise<void> => {
  const props = propsOf(input);
  if (!takesWords(props)) {
    throw new Error("no field");
  }
  await act(async () => {
    props.onChange({ target: { value } });
  });
};
const submit = async (form: Element | null | undefined): Promise<void> => {
  await act(async () => {
    form?.dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true })
    );
  });
  await settle();
};
const ignore = (): void => {
  // A handler's event: nothing else hears it.
};
const press = async (input: Element | null, key: string): Promise<void> => {
  await act(async () => {
    handlers(input).onKeyDown({
      key,
      nativeEvent: { isComposing: false },
      preventDefault: ignore,
      stopPropagation: ignore,
    });
  });
};

beforeEach(() => {
  setServed({});
  const at = document.querySelector("#root");
  if (at === null) {
    throw new Error("no root");
  }
  root = createRoot(at);
  answers = {
    cancelAiAccount: () => {
      // Taken back, with nothing to say.
    },
  };
  calls.length = 0;
  focusing.mockClear();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
});

describe("AI accounts, added from one button", () => {
  it("lists subscriptions and keys in one card, under one button", async () => {
    await show({
      accounts: [account({})],
      connections: [
        {
          agents: 0,
          last4: "AB12",
          provider: "openai",
          source: "settings",
          state: "ready",
        },
      ],
    });
    const card = document.querySelector(".card");
    expect(text(card?.querySelector("h2") ?? null)).toBe("Contas de IA");
    expect(
      [...(card?.querySelectorAll(".ai-providers__part h3") ?? [])].map(
        (h) => h.textContent
      )
    ).toStrictEqual(["Assinaturas", "Chaves de API"]);
    expect(button("Adicionar conta")).toBeDefined();
    expect(button("Conectar assinatura")).toBeUndefined();
    expect(button("Conectar provedor")).toBeUndefined();
  });

  it("names the fallback subscription and offers only ready, shared accounts and saved keys", async () => {
    await show({
      accounts: [
        account({ answers: "everyone" }),
        account({ id: "private", name: "Private" }),
        account({
          answers: "everyone",
          id: "signed-out",
          name: "Signed out",
          state: "signed-out",
        }),
      ],
      connections: [
        { agents: 0, provider: "openai", source: "server", state: "ready" },
        {
          agents: 0,
          id: "review",
          last4: "AB12",
          provider: "gemini",
          source: "settings",
          state: "review",
        },
      ],
      fallbacks: [
        { account: "acc-1", model: "claude-sonnet-5-6", provider: "anthropic" },
      ],
    });
    const order = document.querySelector(".ai-fallbacks");
    expect(text(order)).toContain("Anthropic recebe a conversa");
    expect(text(order)).toContain("plano de Renata Costa (Claude de Renata)");
    const groups = [...(order?.querySelectorAll("optgroup") ?? [])];
    expect(groups.map((g) => g.getAttribute("label"))).toStrictEqual([
      "Claude de Renata (assinatura)",
    ]);
    expect(asked("setAiFallbacks")).toStrictEqual([]);
  });

  it("says what each icon does, and to which account or key", async () => {
    await show({
      accounts: [account({ plan: "max" })],
      connections: [
        {
          agents: 0,
          last4: "AB12",
          provider: "gemini",
          source: "settings",
          state: "ready",
        },
      ],
    });
    const icons = [...document.querySelectorAll("button[title]")];
    expect(icons.map((b) => [b.getAttribute("title"), text(b)])).toStrictEqual([
      ["Renomear", "Renomear Claude de Renata"],
      ["Remover", "Remover Claude de Renata"],
      ["Remover", "Remover Google Gemini"],
    ]);
  });

  it("says once when there is no account at all", async () => {
    await show({});
    expect(text()).toContain(
      "Nenhuma conta de IA está conectada ainda, então os agentes não respondem."
    );
    expect(document.querySelector(".ai-providers__part")).toBeNull();
  });

  it("asks first what kind, and the key goes to the key's own form and back", async () => {
    await show({});
    await click(button("Adicionar conta"));
    const kinds = [
      ...document.querySelectorAll(".ai-accounts__kind strong"),
    ].map((s) => s.textContent);
    expect(kinds).toStrictEqual(["Claude", "ChatGPT", "Grok", "Chave de API"]);
    await click(button("Chave de API", dialog()));
    expect(dialog()?.getAttribute("aria-label")).toBe(
      "Conectar um provedor de IA"
    );
    expect(dialog()?.querySelector('input[type="password"]')).not.toBeNull();
    await click(button("Voltar", dialog()));
    expect(dialog()?.getAttribute("aria-label")).toBe(
      "Adicionar uma conta de IA"
    );
    expect(asked("connectAiAccount")).toStrictEqual([]);
  });

  it("offers no key once every provider has one", async () => {
    const providers = [
      "openai",
      "anthropic",
      "gemini",
      "openrouter",
      "deepseek",
      "moonshot",
      "zai",
      "minimax",
    ] as const;
    await show({
      connections: providers.map((provider) => ({
        agents: 0,
        last4: "AB12",
        provider,
        source: "settings" as const,
        state: "ready" as const,
      })),
    });
    await click(button("Adicionar conta"));
    expect(button("Claude", dialog())).toBeDefined();
    expect(button("Chave de API", dialog())).toBeUndefined();
  });

  it("starts Claude at once under a name of its own, with the page a click away and the code in plain sight", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    expect(asked("connectAiAccount")).toStrictEqual([
      { name: "Claude de Renata", provider: "anthropic" },
    ]);
    const box = dialog();
    expect(box?.querySelector('input[type="password"]')).toBeNull();
    const link = box?.querySelector("a.btn--primary");
    expect(link?.textContent?.trim()).toBe("Entrar com Claude");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("href")).toBe("https://sign-in.example/page");
    expect(button("Copiar link", box)).toBeDefined();
    expect(box?.querySelector('.field input[type="text"]')).not.toBeNull();
    expect(text(box)).toContain("Vai aparecer como Claude de Renata.");
    expect(text(box)).not.toContain("Nome desta conta");
  });

  it("takes the next name when the server says one is taken", async () => {
    answers.connectAiAccount = (p) => {
      const name =
        typeof p === "object" && p !== null && "name" in p
          ? String(p.name)
          : "";
      if (name === "Claude de Renata") {
        throw new Refused("Esse nome já é de outra conta.", "name-taken");
      }
      return { id: "acc-9", signIn: waiting() };
    };
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    expect(asked("connectAiAccount")).toStrictEqual([
      { name: "Claude de Renata", provider: "anthropic" },
      { name: "Claude de Renata 2", provider: "anthropic" },
    ]);
    expect(text(dialog())).toContain("Vai aparecer como Claude de Renata 2.");
  });

  it("says any other refusal, and tries no other name", async () => {
    answers.connectAiAccount = () => {
      throw new Refused(
        "Só quem administra a instalação conecta Claude de Renata.",
        "not-allowed"
      );
    };
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    expect(asked("connectAiAccount")).toHaveLength(1);
    expect(text(dialog()?.querySelector('[role="alert"]') ?? null)).toBe(
      "Só quem administra a instalação conecta Claude de Renata."
    );
  });

  it("shows ChatGPT's code to type, in the same place", async () => {
    answers.connectAiAccount = () => ({
      id: "acc-9",
      signIn: waiting("ABCD-1234"),
    });
    await show({});
    await click(button("Adicionar conta"));
    await click(button("ChatGPT", dialog()));
    const box = dialog();
    expect(box?.querySelector("a.btn--primary")?.textContent?.trim()).toBe(
      "Entrar com ChatGPT"
    );
    expect(box?.querySelector("code")?.textContent).toBe("ABCD-1234");
    expect(text(box?.querySelector(".ai-accounts__code") ?? null)).toContain(
      "Código para digitar na página"
    );
    expect(box?.querySelector("code")?.hasAttribute("aria-label")).toBeFalsy();
    expect(button("Copiar", box)).toBeDefined();
    expect(box?.querySelector(".field input")).toBeNull();
  });

  it("says the rules in one line, and all of them on asking", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    const more = dialog()?.querySelector(".ai-accounts__rule button");
    const whole = dialog()?.querySelector(".ai-accounts__rules p[id]");
    expect(
      text(dialog()?.querySelector(".ai-accounts__rule") ?? null)
    ).toContain("Use só a sua própria assinatura.");
    expect(more?.getAttribute("aria-expanded")).toBe("false");
    expect(whole?.hasAttribute("hidden")).toBeTruthy();
    await click(more ?? undefined);
    expect(more?.getAttribute("aria-expanded")).toBe("true");
    expect(whole?.hasAttribute("hidden")).toBeFalsy();
    expect(text(whole ?? null)).toContain("O e-mail da conta chega ao modelo");
  });

  it("going back ends the sign-in it started", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await click(button("Voltar", dialog()));
    expect(asked("cancelAiAccount")).toStrictEqual([
      { attempt: "try-1", id: "acc-9" },
    ]);
    expect(dialog()?.getAttribute("aria-label")).toBe(
      "Adicionar uma conta de IA"
    );
  });

  it("asks to sign in again only to an account whose sign-in is gone", async () => {
    await show({
      accounts: [
        account({ id: "a", name: "Claude de Renata" }),
        account({
          id: "b",
          name: "ChatGPT de Renata",
          provider: "openai",
          state: "signed-out",
        }),
      ],
    });
    expect(button("Entrar", row("Claude de Renata"))).toBeUndefined();
    expect(button("Entrar de novo", row("ChatGPT de Renata"))).toBeDefined();
    expect(button("Remover", row("Claude de Renata"))).toBeDefined();
  });

  it("going back leaves at once, and ends the sign-in once", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    const ending = later<null>();
    answers.cancelAiAccount = async () => {
      await ending.answer;
    };
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await act(async () => {
      pressed("Voltar");
      pressed("Voltar");
    });
    await settle();
    expect(dialog()?.getAttribute("aria-label")).toBe(
      "Adicionar uma conta de IA"
    );
    expect(asked("cancelAiAccount")).toStrictEqual([
      { attempt: "try-1", id: "acc-9" },
    ]);
    ending.give(null);
    await settle();
  });

  it("asks for the same name again only once the account it left is gone", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    const ending = later<null>();
    answers.cancelAiAccount = async () => {
      await ending.answer;
    };
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await click(button("Voltar", dialog()));
    await click(button("Claude", dialog()));
    expect(text(dialog())).toContain("Preparando");
    expect(asked("connectAiAccount")).toHaveLength(1);
    ending.give(null);
    await settle();
    const name = { name: "Claude de Renata", provider: "anthropic" };
    expect(asked("connectAiAccount")).toStrictEqual([name, name]);
  });

  it("makes no account for whoever goes back before the last one is gone", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    const ending = later<null>();
    answers.cancelAiAccount = async () => {
      await ending.answer;
    };
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await click(button("Voltar", dialog()));
    await click(button("ChatGPT", dialog()));
    await click(button("Voltar", dialog()));
    ending.give(null);
    await settle();
    expect(asked("connectAiAccount")).toHaveLength(1);
  });

  it("says nothing of a retry that failed after it was left", async () => {
    answers.connectAiAccount = () => ({
      id: "acc-9",
      signIn: { attempt: "try-1", reason: "expired", state: "failed" },
    });
    const retried = later<null>();
    answers.signInAiAccount = async () => {
      await retried.answer;
      throw new Error("the account is gone");
    };
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await click(button("Começar de novo", dialog()));
    await click(button("Voltar", dialog()));
    retried.give(null);
    await settle();
    expect(getState().toasts.map((t) => t.text)).not.toContain(
      "the account is gone"
    );
  });

  it("takes no second retry, and ends the one that comes after going back", async () => {
    answers.connectAiAccount = () => ({
      id: "acc-9",
      signIn: { attempt: "try-1", reason: "expired", state: "failed" },
    });
    const retried = later<AiSignIn>();
    answers.signInAiAccount = async () => await retried.answer;
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await click(button("Começar de novo", dialog()));
    expect(
      button("Começar de novo", dialog())?.hasAttribute("disabled")
    ).toBeTruthy();
    await click(button("Voltar", dialog()));
    retried.give({ ...waiting(), attempt: "try-2" });
    await settle();
    expect(asked("signInAiAccount")).toHaveLength(1);
    expect(asked("cancelAiAccount")).toStrictEqual([
      { attempt: "try-1", id: "acc-9" },
      { attempt: "try-2", id: "acc-9" },
    ]);
    expect(dialog()?.getAttribute("aria-label")).toBe(
      "Adicionar uma conta de IA"
    );
  });

  it("keeps Back off while the code is checked", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    const checked = later<{ plan?: string }>();
    answers.finishAiAccount = async () => await checked.answer;
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await type(dialog()?.querySelector(".field input"), "page-code");
    expect(button("Concluir", dialog())?.hasAttribute("disabled")).toBeFalsy();
    await act(async () => {
      dialog()
        ?.querySelector("form")
        ?.dispatchEvent(new window.Event("submit", { bubbles: true }));
    });
    await settle();
    expect(asked("finishAiAccount")).toStrictEqual([
      { attempt: "try-1", code: "page-code", id: "acc-9" },
    ]);
    expect(button("Voltar", dialog())?.hasAttribute("disabled")).toBeTruthy();
    checked.give({});
    await settle();
  });

  it("says an account was connected after its dialog was closed", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    const checked = later<{ plan?: string }>();
    answers.finishAiAccount = async () => await checked.answer;
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await type(dialog()?.querySelector(".field input"), "page-code");
    await act(async () => {
      dialog()
        ?.querySelector("form")
        ?.dispatchEvent(new window.Event("submit", { bubbles: true }));
    });
    await click(button("Cancelar", dialog()));
    expect(dialog()).toBeNull();
    checked.give({ plan: "team" });
    await settle();
    expect(getState().toasts.at(-1)?.text).toMatch(
      /^Assinatura conectada\. Conta de empresa: /u
    );
  });

  it("puts the focus on each screen it shows", async () => {
    const seen: Element[] = [];
    vi.spyOn(window.HTMLElement.prototype, "focus").mockImplementation(
      function record(this: HTMLElement) {
        seen.push(this);
      }
    );
    const made = later<{ id: string; signIn: AiSignIn }>();
    answers.connectAiAccount = async () => await made.answer;
    await show({});
    await click(button("Adicionar conta"));
    expect(seen.at(-1)).toBe(button("Claude", dialog()));
    await click(button("Claude", dialog()));
    expect(seen.at(-1)).toBe(
      dialog()?.querySelector(".ai-accounts__rule button")
    );
    await click(button("Voltar", dialog()));
    expect(seen.at(-1)).toBe(button("Claude", dialog()));
    made.give({
      id: "acc-9",
      signIn: { attempt: "try-1", reason: "expired", state: "failed" },
    });
    await settle();
    answers.connectAiAccount = () => ({
      id: "acc-9",
      signIn: { attempt: "try-1", reason: "expired", state: "failed" },
    });
    answers.signInAiAccount = () => ({ attempt: "try-2", state: "preparing" });
    await click(button("Claude", dialog()));
    seen.length = 0;
    await click(button("Começar de novo", dialog()));
    expect(seen.at(-1)).toBe(
      dialog()?.querySelector(".ai-accounts__rule button")
    );
    vi.restoreAllMocks();
  });

  it.each(["Voltar", "Cancelar"])(
    "ends an account that comes after %s",
    async (leaving) => {
      const made = later<{ id: string; signIn: AiSignIn }>();
      answers.connectAiAccount = async () => await made.answer;
      await show({});
      await click(button("Adicionar conta"));
      await click(button("Claude", dialog()));
      await click(button(leaving, dialog()));
      expect(asked("cancelAiAccount")).toStrictEqual([]);
      made.give({ id: "acc-9", signIn: waiting() });
      await settle();
      expect(asked("cancelAiAccount")).toStrictEqual([
        { attempt: "try-1", id: "acc-9" },
      ]);
    }
  );

  it("ends the sign-in on closing", async () => {
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await click(button("Cancelar", dialog()));
    expect(dialog()).toBeNull();
    expect(asked("cancelAiAccount")).toStrictEqual([
      { attempt: "try-1", id: "acc-9" },
    ]);
  });

  it("stops reading the sign-in once closed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    answers.connectAiAccount = () => ({ id: "acc-9", signIn: waiting() });
    answers.aiAccountSignIn = () => waiting();
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(asked("aiAccountSignIn")).toHaveLength(1);
    await click(button("Cancelar", dialog()));
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(asked("aiAccountSignIn")).toHaveLength(1);
    vi.useRealTimers();
  });

  it("asks no one but its own person to sign in again", async () => {
    await show({
      accounts: [
        account({
          id: "b",
          mine: false,
          name: "Grok de Bruno",
          owner: "Bruno Lima",
          provider: "xai",
          state: "signed-out",
        }),
      ],
    });
    expect(row("Grok de Bruno")).not.toBeNull();
    expect(button("Entrar de novo", row("Grok de Bruno"))).toBeUndefined();
  });

  it("says why once every name is taken", async () => {
    answers.connectAiAccount = (p) => {
      const name =
        typeof p === "object" && p !== null && "name" in p
          ? String(p.name)
          : "";
      throw new Refused(
        `Já existe uma conta chamada ${name}. Escolha outro nome.`,
        "name-taken"
      );
    };
    await show({});
    await click(button("Adicionar conta"));
    await click(button("Claude", dialog()));
    expect(asked("connectAiAccount")).toHaveLength(9);
    expect(text(dialog()?.querySelector('[role="alert"]') ?? null)).toBe(
      "Já existe uma conta chamada Claude de Renata 9. Escolha outro nome."
    );
    expect(button("Começar de novo", dialog())).toBeDefined();
  });
});

const field = (): Element | null =>
  document.querySelector(".ai-accounts__rename input");

describe("an account's name, changed in place", () => {
  it("saves the typed name and gives the focus back to Rename", async () => {
    answers.renameAiAccount = () => {
      // Saved: the list brings the new name when it is read again.
    };
    await show({ accounts: [account({})] });
    await click(button("Renomear", row("Claude de Renata")));
    const input = field();
    expect(input?.getAttribute("aria-label")).toBe(
      "Novo nome para Claude de Renata"
    );
    expect(input?.getAttribute("maxLength")).toBe("40");
    expect(focused()).toBe(input);
    expect(row("Claude de Renata")?.querySelector("strong")).toBeNull();
    expect(button("Renomear", row("Claude de Renata"))).toBeUndefined();
    expect(text(row("Claude de Renata"))).toContain("Pronta");

    await typeIn(input, "  Claude pessoal ");
    await submit(input?.closest("form"));
    expect(asked("renameAiAccount")).toStrictEqual([
      { id: "acc-1", name: "Claude pessoal" },
    ]);
    expect(field()).toBeNull();
    const again = button("Renomear", row("Claude de Renata"));
    expect(again).toBeDefined();
    expect(focused()).toBe(again);
  });

  it("shows the server's refusal in place, and keeps what was typed", async () => {
    answers.renameAiAccount = () => {
      throw new Refused(
        "Já existe uma conta chamada Claude Popcode. Escolha outro nome.",
        "name-taken"
      );
    };
    await show({ accounts: [account({})] });
    await click(button("Renomear", row("Claude de Renata")));
    await typeIn(field(), "Claude Popcode");
    await submit(field()?.closest("form"));
    const alert = row("Claude de Renata")?.querySelector('[role="alert"]');
    expect(text(alert ?? null)).toBe(
      "Já existe uma conta chamada Claude Popcode. Escolha outro nome."
    );
    expect(field()?.getAttribute("aria-invalid")).toBe("true");
    expect(field()?.getAttribute("aria-describedby")).toBe(
      alert?.getAttribute("id")
    );
    expect(field()).toHaveProperty("value", "Claude Popcode");

    await typeIn(field(), "Claude Popcode 2");
    expect(row("Claude de Renata")?.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the editor while a save is out, whatever Escape or Cancel say", async () => {
    const saved = later<null>();
    answers.renameAiAccount = async () => {
      await saved.answer;
    };
    await show({ accounts: [account({})] });
    await click(button("Renomear", row("Claude de Renata")));
    await typeIn(field(), "Claude pessoal");
    await submit(field()?.closest("form"));
    await press(field(), "Escape");
    expect(field()).not.toBeNull();
    expect(
      button("Cancelar", row("Claude de Renata"))?.hasAttribute("disabled")
    ).toBeTruthy();
    saved.give(null);
    await settle();
    expect(field()).toBeNull();
    expect(focused()).toBe(button("Renomear", row("Claude de Renata")));
  });

  it("leaves the name as it was on Escape or Cancel, with nothing asked", async () => {
    await show({ accounts: [account({})] });
    await click(button("Renomear", row("Claude de Renata")));
    await typeIn(field(), "Outro");
    await press(field(), "Escape");
    expect(field()).toBeNull();
    expect(text(row("Claude de Renata")?.querySelector("strong") ?? null)).toBe(
      "Claude de Renata"
    );
    expect(focused()).toBe(button("Renomear", row("Claude de Renata")));

    await click(button("Renomear", row("Claude de Renata")));
    await click(button("Cancelar", row("Claude de Renata")));
    expect(field()).toBeNull();
    expect(focused()).toBe(button("Renomear", row("Claude de Renata")));
    expect(asked("renameAiAccount")).toStrictEqual([]);
  });

  it("can't save an empty name", async () => {
    await show({ accounts: [account({})] });
    await click(button("Renomear", row("Claude de Renata")));
    await typeIn(field(), "   ");
    expect(
      button("Salvar", row("Claude de Renata"))?.hasAttribute("disabled")
    ).toBeTruthy();
  });
});

const UNCONFIRMED = "O servidor não confirmou a mudança.";
// Fixtures: no provider ever gave these.
const KEY = "fixture-key-number-one-AA11";
const OTHER = "fixture-key-number-two-BB22";
const keyOf = (over: Partial<AiConnection> = {}): AiConnection => ({
  agents: 0,
  checkedAt: 10,
  last4: "AA11",
  provider: "openai",
  source: "settings",
  state: "ready",
  ...over,
});
const settingsWith = (...connections: AiConnection[]): AiSettings => ({
  accounts: [],
  connections,
  default: null,
});
const keyField = (): Element | null =>
  dialog()?.querySelector('input[type="password"]') ?? null;
const alertSaid = (): string =>
  text(dialog()?.querySelector('[role="alert"]') ?? null);
const sendKey = async (key: string): Promise<void> => {
  await typeIn(keyField(), key);
  await submit(dialog()?.querySelector("form"));
};
const addKey = async (): Promise<void> => {
  await show({});
  await click(button("Adicionar conta"));
  await click(button("Chave de API", dialog()));
};
const replaceKey = async (old: AiConnection): Promise<void> => {
  await show({ connections: [old] });
  await click(button("Trocar chave"));
};
// The news that every page gets when the accounts change.
const news = async (now: AiSettings): Promise<void> => {
  answers.aiSettings = () => now;
  fake = { ...fake, aiRev: fake.aiRev + 1 };
  await act(async () => {
    root.render(<AiProvidersCard />);
  });
  await settle();
};
const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe("a key whose answer the network lost", () => {
  beforeEach(() => {
    answers.connectAiProvider = () => {
      throw new NoAnswer(UNCONFIRMED);
    };
  });

  it("closes when the server has it, and sends it once", async () => {
    await addKey();
    answers.aiSettings = () => settingsWith(keyOf());
    await sendKey(KEY);
    expect(dialog()).toBeNull();
    expect(asked("connectAiProvider")).toStrictEqual([
      { key: KEY, provider: "openai" },
    ]);
  });

  it("says nothing until the server was read again", async () => {
    await addKey();
    const read = later<AiSettings>();
    answers.aiSettings = async () => await read.answer;
    await sendKey(KEY);
    expect(alertSaid()).toBe("");
    expect(button("Conferindo", dialog())).toBeDefined();
    await act(async () => {
      read.give(settingsWith());
    });
    await settle();
    expect(alertSaid()).toBe(UNCONFIRMED);
  });

  it("says that it could not confirm, and sends it again only when asked", async () => {
    await addKey();
    await sendKey(KEY);
    expect(alertSaid()).toBe(UNCONFIRMED);
    expect(asked("connectAiProvider")).toHaveLength(1);
    expect(
      button("Conferir e salvar", dialog())?.hasAttribute("disabled")
    ).toBeFalsy();
    answers.connectAiProvider = () => {
      // Taken.
    };
    await submit(dialog()?.querySelector("form"));
    expect(dialog()).toBeNull();
    expect(asked("connectAiProvider")).toStrictEqual([
      { key: KEY, provider: "openai" },
      { key: KEY, provider: "openai" },
    ]);
  });

  it("closes once the news say that the server took it after all", async () => {
    await addKey();
    await sendKey(KEY);
    expect(alertSaid()).toBe(UNCONFIRMED);
    await news(settingsWith(keyOf()));
    expect(dialog()).toBeNull();
    expect(asked("connectAiProvider")).toHaveLength(1);
  });

  it("stays for another key that is being typed by then", async () => {
    await addKey();
    await sendKey(KEY);
    await typeIn(keyField(), OTHER);
    expect(alertSaid()).toBe("");
    await news(settingsWith(keyOf()));
    expect(dialog()).not.toBeNull();
  });

  it.each([
    ["the one there before", keyOf({ checkedAt: 5 }), false],
    ["another one, put there meanwhile", keyOf({ last4: "ZZ99" }), false],
    ["one of another provider", keyOf({ provider: "gemini" }), false],
    ["the new one", keyOf(), true],
  ])("tells the key replaced from %s", async (_, now, done) => {
    // Its last characters are the same, as some providers end every key alike.
    await replaceKey(keyOf({ checkedAt: 5 }));
    answers.aiSettings = () => settingsWith(now);
    await sendKey(KEY);
    expect(dialog() === null).toBe(done);
    expect(alertSaid()).toBe(done ? "" : UNCONFIRMED);
  });

  it("goes on reading when the network loses that too", async () => {
    await addKey();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      answers.aiSettings = () => {
        throw new NoAnswer(UNCONFIRMED);
      };
      await typeIn(keyField(), KEY);
      const form = dialog()?.querySelector("form");
      await act(async () => {
        form?.dispatchEvent(
          new window.Event("submit", { bubbles: true, cancelable: true })
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      // The next one is on its way.
      expect(alertSaid()).toBe("");
      await wait(1000);
      expect(alertSaid()).toBe(UNCONFIRMED);
      answers.aiSettings = () => settingsWith(keyOf());
      await wait(3000);
      expect(dialog()).toBeNull();
      expect(asked("connectAiProvider")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the server's own refusal, and reads nothing for it", async () => {
    await addKey();
    answers.connectAiProvider = () => {
      throw new Refused("O provedor recusou a chave.", "not-allowed");
    };
    const before = asked("aiSettings").length;
    await sendKey(KEY);
    expect(alertSaid()).toBe("O provedor recusou a chave.");
    expect(asked("aiSettings")).toHaveLength(before);
  });

  it("closes nothing with an answer that comes after the dialog was closed", async () => {
    await addKey();
    const read = later<AiSettings>();
    answers.aiSettings = async () => await read.answer;
    await sendKey(KEY);
    await click(button("Cancelar", dialog()));
    expect(dialog()).toBeNull();
    await click(button("Adicionar conta"));
    await act(async () => {
      read.give(settingsWith(keyOf()));
    });
    await settle();
    expect(dialog()).not.toBeNull();
  });
});

const fallbackCard = (): Element | null =>
  document.querySelector(".ai-fallbacks");
const saveFallbackOrder = async (): Promise<void> => {
  await click(button("Salvar ordem das reservas", fallbackCard()));
};

describe("a new fallback order whose answer was lost", () => {
  const saved = keyOf({ id: "saved-key", provider: "anthropic" });
  const first = { model: "claude-sonnet-5-6", provider: "anthropic" } as const;
  const next = { model: "claude-opus-5-6", provider: "anthropic" } as const;
  const change = async (): Promise<void> => {
    await show({ ...settingsWith(saved), fallbacks: [first, next] });
    await click(
      fallbackCard()?.querySelector<HTMLButtonElement>('[title^="Remover"]') ??
        undefined
    );
  };

  it("offers no editor on a server without this operation", async () => {
    setServed({ postgres: { methods: ["aiSettings"] } });
    await show(settingsWith(saved));
    expect(fallbackCard()).toBeNull();
  });

  it("uses the confirmed order even when the notification was lost", async () => {
    await change();
    const reads = asked("aiSettings").length;
    answers.setAiFallbacks = () => {
      answers.aiSettings = () => ({
        ...settingsWith(saved),
        fallbacks: [next],
      });
      throw new NoAnswer(UNCONFIRMED);
    };
    await saveFallbackOrder();
    expect(asked("aiSettings")).toHaveLength(reads + 1);
    expect(asked("setAiFallbacks")).toStrictEqual([
      { choices: [{ ...next, connection: saved.id }] },
    ]);
    expect(fallbackCard()?.querySelectorAll("li")).toHaveLength(1);
    expect(button("Salvar ordem das reservas", fallbackCard())).toBeUndefined();
    expect(fallbackCard()?.querySelector('[role="alert"]')).toBeNull();
  });

  it("does not confirm an equal model on a different key", async () => {
    await change();
    answers.setAiFallbacks = () => {
      answers.aiSettings = () => ({
        ...settingsWith({ ...saved, id: "new-key", last4: "BB22" }),
        fallbacks: [next],
      });
      throw new NoAnswer(UNCONFIRMED);
    };
    await saveFallbackOrder();
    expect(button("Salvar ordem das reservas", fallbackCard())).toBeUndefined();
    expect(text(fallbackCard())).toContain("BB22");
    expect(text(fallbackCard()?.querySelector('[role="alert"]'))).toContain(
      UNCONFIRMED
    );
    expect(asked("setAiFallbacks")).toHaveLength(1);
  });

  it("keeps a draft with the same key when the server has a different order", async () => {
    await change();
    answers.setAiFallbacks = () => {
      answers.aiSettings = () => ({
        ...settingsWith(saved),
        fallbacks: [first],
      });
      throw new NoAnswer(UNCONFIRMED);
    };
    await saveFallbackOrder();
    expect(button("Salvar ordem das reservas", fallbackCard())).toBeDefined();
    expect(text(fallbackCard())).toContain("Claude Opus 5.6");
    answers.setAiFallbacks = () => {
      answers.aiSettings = () => ({
        ...settingsWith(saved),
        fallbacks: [next],
      });
    };
    await saveFallbackOrder();
    expect(asked("setAiFallbacks")).toStrictEqual([
      { choices: [{ ...next, connection: saved.id }] },
      { choices: [{ ...next, connection: saved.id }] },
    ]);
    expect(button("Salvar ordem das reservas", fallbackCard())).toBeUndefined();
  });

  it("checks again without sending when the first read was also lost", async () => {
    await change();
    const reads = asked("aiSettings").length;
    answers.setAiFallbacks = () => {
      answers.aiSettings = () => {
        throw new NoAnswer(UNCONFIRMED);
      };
      throw new NoAnswer(UNCONFIRMED);
    };
    await saveFallbackOrder();
    expect(text(fallbackCard()?.querySelector('[role="alert"]'))).toContain(
      UNCONFIRMED
    );
    answers.aiSettings = () => ({ ...settingsWith(saved), fallbacks: [next] });
    await click(button("Verificar ordem no servidor", fallbackCard()));
    expect(asked("aiSettings")).toHaveLength(reads + 2);
    expect(asked("setAiFallbacks")).toHaveLength(1);
    expect(button("Salvar ordem das reservas", fallbackCard())).toBeUndefined();
  });

  it("keeps the draft and shows a refusal without reading the order again", async () => {
    await change();
    const reads = asked("aiSettings").length;
    const refused = "Esta conta não está mais disponível.";
    answers.setAiFallbacks = () => {
      throw new Refused(refused, "not-allowed");
    };
    await saveFallbackOrder();
    expect(asked("aiSettings")).toHaveLength(reads);
    expect(button("Salvar ordem das reservas", fallbackCard())).toBeDefined();
    expect(text(fallbackCard()?.querySelector('[role="alert"]'))).toBe(refused);
  });

  it("takes away old settings when the server refuses to read them", async () => {
    await change();
    answers.setAiFallbacks = () => {
      answers.aiSettings = () => {
        throw new Refused("Sem permissão.", "not-allowed");
      };
      throw new NoAnswer(UNCONFIRMED);
    };
    await saveFallbackOrder();
    expect(fallbackCard()).toBeNull();
    expect(asked("setAiFallbacks")).toHaveLength(1);
  });

  it("does not apply a late confirmation after lost administrator access", async () => {
    await change();
    const read = later<AiSettings>();
    answers.setAiFallbacks = () => {
      answers.aiSettings = async () => await read.answer;
      throw new NoAnswer(UNCONFIRMED);
    };
    await saveFallbackOrder();
    fake = { ...fake, people: [{ ...renata, role: "member" }] };
    await act(async () => {
      read.give({ ...settingsWith(saved), fallbacks: [next] });
    });
    expect(button("Salvar ordem das reservas", fallbackCard())).toBeDefined();
    expect(asked("setAiFallbacks")).toHaveLength(1);
  });
});
