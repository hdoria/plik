import { createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { Refusal } from "../../app/Store";
import { FormDrafts } from "../../core/FormDrafts";
import { type JSON as Json, Routine } from "../../core/Models";
import type { RoutineWebhookDesk } from "../../core/RoutineWebhook";
import { OpenRoutine } from "../OpenRoutine";
import { clearScreen, onScreen, type Props, spoken } from "./onScreen";

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) =>
    Object.fromEntries(all.map((name) => [name, name])),
  phone: { copy: vi.fn(), store: {} as Record<string, unknown> },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: phone.copy }));
vi.mock("expo-haptics", () => ({}));
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => {
  // Every animation is over as soon as it starts.
  const animation = () => ({ start: (done?: () => void) => done?.() });
  return {
    ...names(
      "ActivityIndicator",
      "Modal",
      "Pressable",
      "ScrollView",
      "Text",
      "View"
    ),
    Animated: {
      parallel: animation,
      spring: animation,
      timing: animation,
      Value: class {
        setValue = (): void => undefined;
      },
      View: "Animated.View",
    },
    Easing: { cubic: 0, in: () => 0 },
    Keyboard: { addListener: () => ({ remove: () => undefined }) },
    PanResponder: { create: (panHandlers: object) => ({ panHandlers }) },
    Platform: { OS: "android" },
    useWindowDimensions: () => ({ fontScale: 1, height: 800, width: 400 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("../../app/Store", () => ({
  Refusal: class extends Error {
    constructor(
      readonly why: string,
      readonly offline = false
    ) {
      super(why);
    }
  },
  useStore: () => phone.store,
}));
vi.mock("../../ui/Design", () => ({ Icon: "Icon", Icons: {} }));
vi.mock("../../ui/L10n", () => ({
  L10n: { locale: "pt-BR" },
  t: (word: string, ...args: unknown[]) =>
    args.reduce<string>((out, arg) => out.replace("%@", String(arg)), word),
}));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({}),
}));
// The sheet is the real one. The question is only what it says and does.
vi.mock("../../ui/Scaffolds", async (original) => ({
  ...(await original<object>()),
  Confirm: "Confirm",
}));
vi.mock("../TeamKit", async (original) => ({
  ...names(
    "FormButton",
    "FormColumn",
    "FormError",
    "FormField",
    "FormPicker",
    "FormRow",
    "FormSection",
    "FormToggle",
    "SmallButton"
  ),
  FormSheet: (await original<{ FormSheet: unknown }>()).FormSheet,
  rememberHaptics: () => ({
    selection: () => undefined,
    success: () => undefined,
  }),
}));
vi.mock("../RoutineModel", () => ({ RoutineModel: "RoutineModel" }));

const stored = {
  agentId: "cedar",
  conversationId: "garden",
  enabled: true,
  id: "weekly",
  name: "Garden news",
  prompt: "Summarize what's new",
  schedule: { days: [1], time: "09:00" },
  scope: "channel",
};
const routine = Routine.decode(stored);
const hook = (id: string) => ({
  id,
  repository: "team/project",
  url: `https://test.example/hooks/${id}`,
});
const close = {
  action: "Fechar mesmo assim",
  cancel: "Voltar",
  destructive: true,
  message:
    "O segredo do webhook não aparece de novo. Se ele se perder, será preciso trocar o endereço e o segredo.",
  title: "Fechar sem copiar o segredo?",
};
const saveAnyway = {
  ...close,
  action: "Salvar mesmo assim",
  title: "Salvar sem copiar o segredo?",
};
const discard = {
  ...close,
  action: "Descartar",
  cancel: "Continuar editando",
  title: "Descartar as mudanças?",
};

const closed = vi.fn<() => void>();
let desk: RoutineWebhookDesk;
let now: Json;
let sent: string[];
let changed: PromiseWithResolvers<Json>;
let saved: PromiseWithResolvers<Json>;

const show = () =>
  onScreen(createElement(OpenRoutine, { onDismiss: closed, routine }));
const settles = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const titled = (title: string) =>
  show().find(({ props }) => props.title === title)?.props;
/** What the phone asks, without what answers it. */
const asked = () => {
  const question = show().find(({ type }) => type === "Confirm")?.props;
  if (!question) {
    return null;
  }
  const { onConfirm: _yes, onDismiss: _no, ...words } = question;
  return words;
};
/** The phone's question closes itself with either answer. */
const answers = (yes: boolean) => {
  const question = show().find(({ type }) => type === "Confirm")!.props;
  question.onDismiss!();
  if (yes) {
    question.onConfirm!();
  }
};
/** A button of the sheet's bar, by its word. */
const bar = (word: string) =>
  show()
    .find(({ props, type }) => type === "Text" && props.children === word)
    ?.within.at(-1)?.props;
const press = (word: string) => {
  const button = bar(word);
  if (button?.disabled === false) {
    button.onPress!();
  }
};
type Pulled = Props & {
  onPanResponderRelease?: (e: null, g: { dy: number; vy: number }) => void;
};
const leaves: [string, () => void][] = [
  ["Cancelar", () => press("Cancelar")],
  [
    "the phone's Back",
    () =>
      show()
        .find(({ type }) => type === "Modal")!
        .props.onRequestClose!(),
  ],
  [
    "a tap outside",
    () =>
      show()
        .find(({ props }) => props.accessible === false && props.onPress)!
        .props.onPress!(),
  ],
  [
    "a pull down",
    () =>
      show()
        .map(({ props }) => props as Pulled)
        .find(({ onPanResponderRelease }) => onPanResponderRelease)!
        .onPanResponderRelease!(null, { dy: 700, vy: 0 }),
  ],
];

/** Asks for another address and secret, and leaves the answer to come. */
const rotates = () => {
  changed = Promise.withResolvers<Json>();
  titled("Trocar endereço e segredo")!.onClick!();
  answers(true);
};
/** And it comes, with this secret. */
const gets = async (secret: string) => {
  rotates();
  now = { deliveries: [], hook: hook(secret), manageable: true };
  changed.resolve({ secret, view: now });
  await settles();
  expect(spoken(show())).toContain(secret);
};
const copies = async () => {
  titled("Copiar segredo")!.onClick!();
  await settles();
};
const renames = () =>
  show()
    .find(
      ({ props, type }) => type === "FormField" && props.value === routine.name
    )!
    .props.onValueChange!("Orchard news");

const opens = async (edits: boolean) => {
  clearScreen();
  phone.store.canEdit = () => edits;
  show();
  await settles();
  expect(spoken(show())).toContain(hook("first").url);
};

beforeEach(() => {
  closed.mockClear();
  phone.copy.mockReset().mockResolvedValue(true);
  now = { deliveries: [], hook: hook("first"), manageable: true };
  sent = [];
  saved = Promise.withResolvers<Json>();
  phone.store = {
    conversation: () => ({ isChannel: true }),
    conversations: [],
    isLive: true,
    launch: (work: () => Promise<void>) => void work(),
    phase: "live",
    removeRoutine: () => {
      sent.push("removeRoutine");
      return Promise.resolve();
    },
    request: (method: string) => {
      sent.push(method);
      if (method === "saveRoutine") {
        return saved.promise;
      }
      return method === "routineWebhook"
        ? Promise.resolve(now)
        : changed.promise;
    },
    routines: [routine],
    servesRoutineWebhook: true,
    servesSources: false,
    showsRoutineWebhook: (shown: RoutineWebhookDesk) => {
      desk = shown;
      void desk.load();
      return () => desk.forget();
    },
    showsSources: () => () => undefined,
    team: [{ id: "cedar", name: "Cedar" }],
  };
});

describe.each([
  ["in the form of a routine", true],
  ["for whoever only sees the routine", false],
])("a new secret %s", (_, edits) => {
  beforeEach(() => opens(edits));

  test.each(leaves)(
    "is asked about once, before %s closes the sheet over it",
    async (_way, leave) => {
      await gets("second");
      leave();
      expect(closed).not.toHaveBeenCalled();
      expect(asked()).toEqual(close);
      answers(false);
      expect(asked()).toBeNull();
      expect(spoken(show())).toContain("second");
      expect(closed).not.toHaveBeenCalled();

      leave();
      answers(true);
      expect(closed).toHaveBeenCalledTimes(1);
    }
  );

  test.each(leaves)(
    "already copied, %s closes the sheet as before",
    async (_way, leave) => {
      await gets("second");
      await copies();
      leave();
      expect(asked()).toBeNull();
      expect(closed).toHaveBeenCalledTimes(1);
    }
  );

  test.each(leaves)(
    "still on its way, %s waits for it, and for no more than its answer",
    async (_way, leave) => {
      rotates();
      leave();
      expect([asked(), closed.mock.calls]).toEqual([null, []]);
      now = { deliveries: [], hook: hook("second"), manageable: true };
      changed.resolve({ secret: "second", view: now });
      await settles();
      expect(spoken(show())).toContain("second");
      expect([asked(), closed.mock.calls]).toEqual([null, []]);
      await copies();
      leave();
      expect(closed).toHaveBeenCalledTimes(1);
    }
  );

  test.each(leaves)("none on the screen, %s closes it", (_way, leave) => {
    leave();
    expect(asked()).toBeNull();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  test.each([
    [
      "its answer is lost",
      () =>
        changed.reject(Object.assign(new Error("timeout"), { offline: true })),
    ],
    [
      "it is refused",
      () => changed.reject(Object.assign(new Error("no"), { offline: false })),
    ],
    ["the connection drops", () => desk.disconnected()],
    ["this person is signed out", () => desk.forget()],
    ["the routine is deleted", () => desk.follow(null)],
  ])("lets the sheet close when %s", async (_why, ends) => {
    rotates();
    press("Cancelar");
    expect(closed).not.toHaveBeenCalled();
    ends();
    await settles();
    press("Cancelar");
    expect(asked()).toBeNull();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["says no", () => phone.copy.mockResolvedValue(false)],
    ["fails", () => phone.copy.mockRejectedValue(new Error("no"))],
  ])("isn't copied when the clipboard %s", async (_why, breaks) => {
    await gets("second");
    breaks();
    await copies();
    press("Cancelar");
    expect(asked()).toEqual(close);
  });

  test("after a copied one has to be copied too", async () => {
    await gets("second");
    await copies();
    await gets("third");
    press("Cancelar");
    expect(asked()).toEqual(close);
  });

  test.each(leaves)(
    "hidden while the connection is gone, is asked about before %s closes the sheet",
    async (_way, leave) => {
      await gets("second");
      desk.disconnected();
      expect(spoken(show())).not.toContain("second");
      leave();
      expect(closed).not.toHaveBeenCalled();
      expect(asked()).toEqual(close);
      answers(false);
      await desk.load();
      expect(spoken(show())).toContain("second");
      expect(titled("Copiar segredo")).toBeDefined();

      desk.disconnected();
      leave();
      answers(true);
      expect(closed).toHaveBeenCalledTimes(1);
    }
  );

  test("takes its question with it, and the next one doesn't bring it back", async () => {
    await gets("second");
    press("Cancelar");
    expect(asked()).toEqual(close);
    desk.forget();
    expect(asked()).toBeNull();
    await desk.load();
    await gets("third");
    expect(asked()).toBeNull();
  });
});

describe("saving the form, which closes it too,", () => {
  beforeEach(() => opens(true));

  test("asks first over a secret nobody copied, and again if it is refused", async () => {
    await gets("second");
    sent = [];
    press("Salvar");
    expect(asked()).toEqual(saveAnyway);
    answers(false);
    await settles();
    expect([asked(), sent, closed.mock.calls]).toEqual([null, [], []]);

    press("Salvar");
    answers(true);
    await settles();
    expect(sent).toEqual(["saveRoutine"]);
    saved.reject(new Refusal("Not now"));
    await settles();
    expect(spoken(show())).toContain("second");
    expect(closed).not.toHaveBeenCalled();
    press("Salvar");
    expect(asked()).toEqual(saveAnyway);

    saved = Promise.withResolvers<Json>();
    answers(true);
    saved.resolve(stored);
    await settles();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  test("waits for a secret still on its way", async () => {
    // A tap that was waiting when the change began finds the buttons of before.
    const [cancel, save] = [bar("Cancelar")!, bar("Salvar")!];
    rotates();
    save.onPress!();
    cancel.onPress!();
    press("Salvar");
    await settles();
    expect(sent).toEqual(["routineWebhook", "configureRoutineWebhook"]);
    expect([asked(), closed.mock.calls]).toEqual([null, []]);
  });

  test("goes straight with it copied, or with none", async () => {
    press("Salvar");
    expect(asked()).toBeNull();
    saved.reject(new Refusal("Not now"));
    await settles();
    await gets("second");
    await copies();
    press("Salvar");
    await settles();
    expect(asked()).toBeNull();
    expect(sent.filter((method) => method === "saveRoutine")).toHaveLength(2);
  });
});

describe("leaving the form with changes not saved", () => {
  beforeEach(() => opens(true));

  test("says in the same question that the secret goes too", async () => {
    await gets("second");
    renames();
    press("Cancelar");
    expect(asked()).toEqual(discard);
    answers(true);
    expect(asked()).toBeNull();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  test("speaks of no secret when there is none to lose", async () => {
    renames();
    press("Cancelar");
    expect(asked()).toMatchObject({ action: "Descartar" });
    expect(asked()?.message ?? null).toBeNull();
    answers(false);
    await gets("second");
    await copies();
    press("Cancelar");
    expect(asked()).toMatchObject({ action: "Descartar" });
    expect(asked()?.message ?? null).toBeNull();
  });
});

describe("leaving for later a save that got no answer", () => {
  const later = () => titled("Continuar depois");
  let drafts: FormDrafts;

  beforeEach(async () => {
    drafts = new FormDrafts({
      request: () => Promise.reject(new Error("not asked")),
      serves: () => false,
    });
    Object.assign(phone.store, {
      formDrafts: drafts,
      routinesNow: () => Promise.reject(new Error("no answer")),
    });
    await opens(true);
    press("Salvar");
    saved.reject(Object.assign(new Error("timeout"), { offline: true }));
    await settles();
    expect([later()?.enabled, closed.mock.calls]).toEqual([true, []]);
  });
  const kept = () => drafts.form("routine", "weekly").get()?.pending;

  test("asks about the secret, and keeps the draft with either answer", async () => {
    await gets("second");
    later()!.onClick!();
    expect(closed).not.toHaveBeenCalled();
    expect(asked()).toEqual(close);
    answers(false);
    expect(asked()).toBeNull();
    expect(spoken(show())).toContain("second");
    expect([closed.mock.calls, kept()]).toEqual([[], true]);

    later()!.onClick!();
    answers(true);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(kept()).toBe(true);
  });

  test.each([
    { copy: false, name: "nobody copied, it stays", times: 0 },
    { copy: true, name: "already copied, it is checked and closes", times: 1 },
  ])(
    "back from another app with a secret $name",
    async ({ copy, times }) => {
      await gets("second");
      if (copy) {
        await copies();
      }
      Object.assign(phone.store, {
        phase: "connecting",
        routinesNow: () => Promise.resolve([routine]),
      });
      desk.disconnected();
      show();
      phone.store.phase = "live";
      void desk.load();
      show();
      await settles();
      await settles();
      expect(closed).toHaveBeenCalledTimes(times);
      if (!copy) {
        expect(spoken(show())).toContain("second");
        expect(kept()).toBe(true);
      }
    }
  );

  test("waits for a secret still on its way", async () => {
    const before = later()!;
    rotates();
    before.onClick!();
    expect(later()?.enabled).toBe(false);
    expect([asked(), closed.mock.calls]).toEqual([null, []]);
    now = { deliveries: [], hook: hook("second"), manageable: true };
    changed.resolve({ secret: "second", view: now });
    await settles();
    expect(later()?.enabled).toBe(true);
  });

  test("goes straight with it copied, or with none", async () => {
    later()!.onClick!();
    expect(asked()).toBeNull();
    expect(closed).toHaveBeenCalledTimes(1);
    await gets("second");
    await copies();
    later()!.onClick!();
    expect(asked()).toBeNull();
    expect(closed).toHaveBeenCalledTimes(2);
  });

  test("has no question left when the secret goes, nor with the next one", async () => {
    await gets("second");
    later()!.onClick!();
    expect(asked()).toEqual(close);
    desk.forget();
    expect(asked()).toBeNull();
    await desk.load();
    await gets("third");
    expect(asked()).toBeNull();
  });
});

test("deleting the routine asks only about the routine", async () => {
  await opens(true);
  await gets("second");
  titled("Apagar rotina")!.onClick!();
  expect(asked()?.title).toBe("Apagar Garden news?");
  answers(true);
  await settles();
  expect(sent.at(-1)).toBe("removeRoutine");
  expect(asked()).toBeNull();
  expect(closed).toHaveBeenCalledTimes(1);
});
