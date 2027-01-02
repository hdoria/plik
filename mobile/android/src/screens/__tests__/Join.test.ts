import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Http } from "../../core/Http";
import type { HttpRequest } from "../../core/Http";
import { Pairing } from "../../core/Pairing";
import { InviteSheet, NameSheet } from "../Join";
import { clearScreen, drawsAgain, onScreen } from "./onScreen";
import type { Piece, Props } from "./onScreen";

const phone = vi.hoisted(() => ({
  back: () => {},
  onboarding: [] as unknown[][],
  store: {} as Record<string, unknown>,
}));
const named = vi.hoisted(
  () =>
    (...names: string[]): Record<string, string> =>
      Object.fromEntries(names.map((name) => [name, name]))
);
// The pictures of the app are only read by the phone's own bundler.
await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  createRequire(import.meta.url).extensions[".png"] = () => null;
});
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  ...named("KeyboardAvoidingView", "Pressable", "ScrollView", "Text", "View"),
  Animated: {
    Value: class {},
    View: "Animated.View",
    spring: () => ({ start: () => {} }),
  },
  BackHandler: {
    addEventListener: (_: string, back: () => void) => {
      phone.back = back;
      return { remove: () => {} };
    },
  },
  Keyboard: { dismiss: () => {} },
  Platform: { OS: "android" },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({}),
}));
vi.mock("expo-image", () => named("Image"));
vi.mock("../../app/Store", () => ({ useStore: () => phone.store }));
vi.mock("../../ui/Components", () => named("PersonFace"));
vi.mock("../../ui/Design", () => ({
  ...named("BigButton", "BigField", "Chip", "Field", "Flow", "Icon"),
  ...named("QuietButton"),
  Icons: {},
}));
vi.mock("../../ui/L10n", () => {
  const t = (text: string, ...said: unknown[]) => [text, ...said].join("|");
  return { L10n: { isEnglish: true }, t, tp: t };
});
vi.mock("../../ui/ProfilePicture", () => ({ choosePicture: () => null }));
vi.mock("../../ui/Scaffolds", () => ({
  ...named("Sheet"),
  useKeyboardHeight: () => 0,
}));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  useTheme: () => ({}),
}));
vi.mock("../StartPieces", () => ({
  ...named("OnboardingBar"),
  OnboardingMemo: {
    joined: (...said: unknown[]) => {
      phone.onboarding.push(said);
      return Promise.resolve();
    },
  },
}));

const UNSURE = "Nobody knows if it was saved";

describe("the profile, while it is saved", () => {
  let closed: number;
  let sent: unknown[][];
  let answer: (lost?: Error) => void;

  const shown = async (): Promise<Piece[]> => {
    await new Promise((resolve) => {
      setTimeout(resolve);
    });
    return onScreen(
      createElement(NameSheet, {
        onDismiss: () => {
          closed += 1;
        },
      })
    );
  };
  const all = async (type: string): Promise<Props[]> =>
    (await shown()).filter((piece) => piece.type === type).map((p) => p.props);
  const typed = async (): Promise<unknown[]> =>
    (await all("Field")).map(({ value }) => value);
  const sheet = async (): Promise<Props | undefined> =>
    (await all("Sheet")).at(0);

  beforeEach(() => {
    clearScreen();
    closed = 0;
    sent = [];
    phone.store = {
      launch: (work: () => Promise<unknown>) => void work(),
      me: { about: "Sales", name: "Ana", picture: "data:x" },
      needsName: false,
      setMyName: (...said: unknown[]) => {
        sent.push(said);
        return new Promise<void>((save, fail) => {
          answer = (lost) => (lost === undefined ? save() : fail(lost));
        });
      },
    };
  });

  it("says whose picture is over the field: their name isn't written beside it", async () => {
    expect(await all("PersonFace")).toMatchObject([
      { alone: true, person: { name: "Ana" } },
    ]);
  });

  it("takes nothing else, and doesn't go away", async () => {
    const [name, about] = await all("Field");
    name?.onValueChange?.("Ana Prado");
    (await sheet())?.onConfirm?.();
    about?.onValueChange?.("Support"); // before the next drawing
    expect((await all("Field")).map(({ editable }) => editable)).toStrictEqual([
      false,
      false,
    ]);
    await expect(typed()).resolves.toStrictEqual(["Ana Prado", "Sales"]);
    expect(
      (await all("QuietButton")).map(({ enabled }) => enabled)
    ).toStrictEqual([false, false]);
    const held = await sheet();
    expect(held?.dismissable).toBe(false);
    held?.onCancel?.();
    expect(closed).toBe(0);

    answer();
    await shown();
    expect([closed, sent]).toStrictEqual([1, [["Ana Prado", undefined]]]);
  });

  it("says that nobody knows, with what was typed still there", async () => {
    const [name] = await all("Field");
    name?.onValueChange?.("Ana Prado");
    (await sheet())?.onConfirm?.();
    await shown();
    answer(new Error(UNSURE));
    await shown();
    expect((await all("Text")).map(({ children }) => children)).toContain(
      UNSURE
    );
    await expect(typed()).resolves.toStrictEqual(["Ana Prado", "Sales"]);
    expect((await all("Field")).every(({ editable }) => editable)).toBe(true);
    const open = await sheet();
    expect([closed, open?.dismissable]).toStrictEqual([0, true]);
    open?.onCancel?.();
    expect(closed).toBe(1);
  });
});

describe("coming in by a link for several people", () => {
  const FLOW = "s".repeat(43);
  const KEY = "p_abcdefghijklmnopqrstuvwxyz";
  const by = { by: "Ana", joinsAs: "You join as a Member.", role: "member" };
  const link = { ...by, owner: "Bia", shared: true };
  const proved = { flow: `${FLOW}mark`, join: by };
  let answers: [status: number, body: object | null][];
  let asked: HttpRequest[];
  let kept: unknown[][];
  let opened: unknown[];
  let left: number;
  let keeping: () => void;

  const pairing = new Pairing({
    invite: "AbCdEfGhIjKlMnOpQrStUv",
    origin: "https://ana.example.com",
  });
  const servers = {
    deviceName: "Pixel 8",
    keep: (...said: unknown[]) => {
      keeping();
      kept.push(said);
      return { id: "s1" };
    },
  } as unknown as Parameters<typeof InviteSheet>[0]["servers"];
  const sheet = () =>
    createElement(InviteSheet, {
      joined: (server) => opened.push(server),
      onDismiss: () => {
        left += 1;
      },
      pairing,
      servers,
    });
  const shown = async (): Promise<Piece[]> => {
    const node = sheet();
    onScreen(node);
    await new Promise((resolve) => {
      setTimeout(resolve);
    });
    return onScreen(node);
  };
  const texts = async (): Promise<string[]> =>
    (await shown())
      .flatMap(({ props }) => [props.children, props.title])
      .filter((text): text is string => typeof text === "string");
  const piece = async (type: string, title?: string) => {
    const found = (await shown()).find(
      ({ props, type: is }) =>
        is === type && (title === undefined || props.title === title)
    );
    return found?.props;
  };
  const go = async (typed?: string) => {
    if (typed !== undefined) {
      (await piece("BigField"))?.onValueChange?.(typed);
    }
    (await piece("BigButton"))?.onClick?.();
    await shown();
  };
  const said = () =>
    asked.slice(1).map(({ body }) => JSON.parse(String(body)) as object);

  beforeEach(() => {
    clearScreen();
    [answers, asked, kept, opened, left] = [[[200, link]], [], [], [], 0];
    phone.onboarding = [];
    keeping = () => {};
    Http.setDefault({
      request: (request) => {
        asked.push(request);
        const [status, body] = answers.shift() ?? [500, {}];
        return body === null
          ? Promise.reject(new Error("no answer"))
          : Promise.resolve({
              bytes: new Uint8Array(),
              status,
              text: JSON.stringify(body),
            });
      },
      stream: () => Promise.reject(new Error("no stream")),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes from who invited to the email, the code, the name, and in", async () => {
    const card = await texts();
    expect(card).toContain("%@ te chamou pro time|Ana");
    expect(card).toContain("Servidor de %@|Bia");
    expect(card).toContain("You join as a Member.");
    expect(await piece("BigButton", "Receber código")).toMatchObject({
      enabled: false,
    });
    answers = [
      [200, { flow: FLOW, resendIn: 30 }],
      [200, proved],
      [200, { key: KEY }],
    ];
    await go("rui@example.com");
    expect(await texts()).toContain("Confira seu e-mail");
    await go("123 456");
    await expect(piece("BigButton")).resolves.toMatchObject({
      title: "Entrar no time",
    });
    (await piece("Chip", "Vendas"))?.onClick?.();
    await go("Rui");
    expect(said()).toMatchObject([
      { do: "email", email: "rui@example.com" },
      { code: "123456", do: "code", flow: FLOW },
      { do: "join", flow: `${FLOW}mark`, person: "Rui" },
    ]);
    expect(kept).toStrictEqual([["https://ana.example.com", KEY]]);
    expect(phone.onboarding).toStrictEqual([[{ id: "s1" }, "Vendas"]]);
    expect([opened, left]).toStrictEqual([[{ id: "s1" }], 1]);
  });

  it.each(["Ana", "Ana 🌺", "Bia Souza"])(
    "picks no color for who invited from their name, %s: the one they have on the team comes from their id",
    async (name) => {
      answers = [[200, { ...link, by: name }]];
      await expect(piece("PersonFace")).resolves.toMatchObject({
        person: { id: "", name },
      });
    }
  );

  it("opens an account there was, without the steps of someone new", async () => {
    answers.push([200, { flow: FLOW, resendIn: 0 }], [200, { key: KEY }]);
    await shown();
    await go("rui@example.com");
    await go("123456");
    expect([kept.length, opened.length, phone.onboarding]).toStrictEqual([
      1,
      1,
      [],
    ]);
  });

  it("says each problem aloud, and keeps the code nowhere once it is over", async () => {
    answers.push(
      [429, { error: "limited", retryIn: 90 }],
      [200, { flow: FLOW, resendIn: 30 }],
      [400, { error: "code", left: 2 }],
      [410, { error: "gone" }],
      [200, { flow: FLOW, resendIn: 30 }]
    );
    await shown();
    const problem = async () =>
      (await shown()).find(
        ({ props }) => props.accessibilityLiveRegion === "assertive"
      )?.props.children;
    const words = async () =>
      ((await problem()) as { props: { text: string } } | null)?.props.text;
    expect(await problem()).toBeNull();
    await go("rui@example.com");
    expect(await words()).toBe(
      "Muitos pedidos por agora. Tente de novo em %lld minutos.|2"
    );
    await go();
    expect(await problem()).toBeNull();
    await expect(
      piece("QuietButton", "Daqui a pouco dá para pedir outro")
    ).resolves.toMatchObject({ enabled: false });
    await go("111111");
    expect(await words()).toBe(
      "Esse código não confere. Restam %lld tentativas.|2"
    );
    await go();
    expect(await words()).toBe("Esse código não vale mais. Peça outro.");
    await expect(piece("BigField")).resolves.toMatchObject({
      value: "rui@example.com",
    });
    await go();
    await expect(piece("BigField")).resolves.toMatchObject({ value: "" });
  });

  it("doesn't blame the internet when the address leads somewhere else", async () => {
    answers.push([302, {}]);
    await shown();
    await go("rui@example.com");
    const problem = (await shown()).find(
      ({ props }) => props.accessibilityLiveRegion === "assertive"
    )?.props.children;
    expect(problem).toMatchObject({
      props: {
        text: "O endereço deste link leva a outro lugar, e o app não segue para lá. Peça um link com o endereço certo, ou tente em outra rede.",
      },
    });
  });

  it("asks for no name when it couldn't read the invite, and tries again", async () => {
    answers = [
      [200, {}],
      [200, null],
      [200, link],
    ];
    const failed = async () => {
      const now = await texts();
      expect(now).toContain("Não deu pra conectar");
      expect(now).not.toContain("Carregando…");
      await expect(piece("BigField")).resolves.toBeUndefined();
      await expect(piece("BigButton", "Tentar de novo")).resolves.toMatchObject(
        { busy: false, enabled: true }
      );
      const problem = (await shown()).find(
        ({ props }) => props.accessibilityLiveRegion === "assertive"
      )?.props.children;
      expect(problem).toMatchObject({
        props: {
          text: "Não consegui falar com o seu servidor. Confira a internet e tente de novo.",
        },
      });
    };
    await failed();
    await go();
    await failed();
    // Two quick taps are one.
    const again = await piece("BigButton");
    again?.onClick?.();
    again?.onClick?.();
    expect(await texts()).toContain("Servidor de %@|Bia");
    await expect(piece("BigField")).resolves.toMatchObject({
      placeholder: "E-mail",
    });
    expect(asked).toHaveLength(3);
  });

  it("asks for another code, or for another email", async () => {
    answers.push(
      [200, { flow: FLOW, resendIn: 0 }],
      [200, { flow: `${FLOW}2`, resendIn: 0 }]
    );
    await shown();
    await go("rui@example.com");
    (await piece("QuietButton", "Enviar outro código"))?.onClick?.();
    await shown();
    expect(said().at(-1)).toMatchObject({ do: "email", flow: FLOW });
    (await piece("QuietButton", "Usar outro e-mail"))?.onClick?.();
    await expect(piece("BigField")).resolves.toMatchObject({
      value: "rui@example.com",
    });
  });

  it("goes back to the email from the name, and never from an invite for one", async () => {
    answers.push([200, { flow: FLOW, resendIn: 0 }], [200, proved]);
    await shown();
    await go("rui@example.com");
    await go("123456");
    (await piece("QuietButton", "Usar outro e-mail"))?.onClick?.();
    expect(await texts()).toContain("E-mail");
    await expect(piece("BigField")).resolves.toMatchObject({
      value: "rui@example.com",
    });
    clearScreen();
    answers = [[200, { owner: "Bia", role: "member" }]];
    expect(await texts()).toContain("Como te chamam?");
    await expect(
      piece("QuietButton", "Usar outro e-mail")
    ).resolves.toBeUndefined();
  });

  it("shows an invite that changed before another yes, with the name still there", async () => {
    const other = {
      by: "Caio",
      joinsAs: "You join as an Admin.",
      role: "admin",
    };
    answers.push(
      [200, { flow: FLOW, resendIn: 0 }],
      [200, proved],
      [400, { error: "changed", flow: `${FLOW}new`, join: other, message: "" }]
    );
    await shown();
    await go("rui@example.com");
    await go("123456");
    await go("Rui");
    const now = await texts();
    expect(now).toContain(
      "O convite mudou enquanto esta página estava aberta. Confira e confirme de novo."
    );
    expect(now).toContain("%@ te chamou pro time|Caio");
    expect(now).toContain("You join as an Admin.");
    await expect(piece("BigField")).resolves.toMatchObject({ value: "Rui" });
    expect(kept).toStrictEqual([]);
  });

  it("says that a link stopped, with only a way out", async () => {
    answers = [[200, { owner: "Bia", shared: true }]];
    expect(await texts()).toContain("Este convite não vale mais");
    await expect(piece("BigField")).resolves.toBeUndefined();
    await go();
    expect(left).toBe(1);
    phone.back();
    expect(left).toBe(2);
  });

  it("says that an invite for one is over on opening, and asks for no name", async () => {
    answers = [[200, { owner: "Bia" }]];
    const over = await texts();
    expect(over).toContain("Este convite não vale mais");
    expect(over).toContain(
      "Ele já foi usado, passou de 7 dias ou foi cancelado. Peça um link novo a quem te chamou."
    );
    await expect(piece("BigField")).resolves.toBeUndefined();
    await expect(piece("BigButton")).resolves.toMatchObject({
      title: "Fechar",
    });
  });

  it.each<[string, object]>([
    ["several people", { ...link, noCode: true }],
    ["one person", { ...by, codeTo: "r•••@example.com", noCode: true, owner: "Bia" }],
  ])(
    "says before any tap that no code can go, by an invite for %s",
    async (_, body) => {
      answers = [[200, body]];
      const now = await texts();
      expect(now).toContain("Este convite não pode ser aceito agora");
      expect(now).toContain(
        "Ele pede um código por e-mail, e este servidor não está enviando e-mail. Peça outro convite a quem te chamou."
      );
      expect(now.join()).not.toMatch(
        /Receber código|Vamos enviar|r•••|te chamou pro time|You join/u
      );
      expect(now).toContain("Convite pro time");
      await expect(piece("BigField")).resolves.toBeUndefined();
      await expect(piece("QuietButton")).resolves.toBeUndefined();
      await expect(piece("BigButton")).resolves.toMatchObject({
        enabled: true,
        title: "Fechar",
      });
      await go();
      expect([left, said()]).toStrictEqual([1, []]);
    }
  );

  it.each<[string, [number, object | null]]>([
    ["several people", [200, link]],
    ["whom no code can go", [200, { ...link, noCode: true }]],
    ["one person whose invite is over", [200, { owner: "Bia" }]],
    ["one person", [200, { owner: "Bia", role: "member" }]],
    ["someone the server didn't tell of", [200, null]],
    ["someone a page that isn't its own answers for", [200, {}]],
    ["no one anymore", [200, { owner: "Bia", shared: true }]],
  ])("shows the server's address over an invite for %s", async (_, answer) => {
    // Before the server said anything, and so before any field.
    const first = onScreen(sheet());
    expect(first.map(({ type }) => type)).not.toContain("BigField");
    expect(first.map(({ props }) => props.children)).toContain(
      "ana.example.com"
    );
    clearScreen();
    answers = [answer];
    expect(await texts()).toContain("ana.example.com");
  });

  it("goes to the field of each step they are led to, and to none by itself", async () => {
    answers.push(
      [200, { flow: FLOW, resendIn: 0 }],
      [400, { error: "code", left: 2 }],
      [200, proved]
    );
    const focus = async () => {
      const field = await piece("BigField");
      return [field?.placeholder, field?.autoFocus];
    };
    await expect(focus()).resolves.toStrictEqual(["E-mail", false]);
    await go("rui@example.com");
    const digits = "Os 6 dígitos do e-mail";
    await expect(focus()).resolves.toStrictEqual([digits, true]);
    await go("111111");
    await expect(focus()).resolves.toStrictEqual([digits, false]);
    await go("123456");
    await expect(focus()).resolves.toStrictEqual(["Seu nome", true]);
    (await piece("QuietButton", "Usar outro e-mail"))?.onClick?.();
    await expect(focus()).resolves.toStrictEqual(["E-mail", true]);
  });

  // Its end says whose server it is.
  it("never cuts the server's address, however long", async () => {
    const address = () =>
      onScreen(sheet()).filter(
        ({ props }) => props.children === "ana.example.com"
      );
    const cut = ({ props }: Piece) => "numberOfLines" in props;
    expect(address().map(cut)).toStrictEqual([false]); // nobody said whose it is
    await shown();
    expect(address().map(cut)).toStrictEqual([false]);
  });

  it("asks nothing more of the server once it left the screen", async () => {
    await shown();
    (await piece("BigField"))?.onValueChange?.("rui@example.com");
    const send = await piece("BigButton");
    onScreen(null);
    send?.onClick?.();
    expect(said()).toStrictEqual([]);
  });

  it("holds what was typed while it is on its way", async () => {
    const editable = () =>
      onScreen(sheet()).find(({ type }) => type === "BigField")?.props.editable;
    answers.push([200, { flow: FLOW, resendIn: 0 }], [200, proved]);
    const goes = async (typed: string) => {
      (await piece("BigField"))?.onValueChange?.(typed);
      const button = await piece("BigButton");
      const before = editable();
      button?.onClick?.();
      return [before, editable()];
    };
    await expect(goes("rui@example.com")).resolves.toStrictEqual([true, false]);
    await expect(goes("123456")).resolves.toStrictEqual([true, false]);
  });

  it("lets another code go when its time comes, by itself", async () => {
    answers.push([200, { flow: FLOW, resendIn: 30 }]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await shown();
    await go("rui@example.com");
    const soon = "Daqui a pouco dá para pedir outro";
    await expect(piece("QuietButton", soon)).resolves.toBeDefined();
    vi.advanceTimersByTime(25_000);
    expect(drawsAgain()).toBe(false);
    vi.advanceTimersByTime(6000);
    expect(drawsAgain()).toBe(true);
    await expect(
      piece("QuietButton", "Enviar outro código")
    ).resolves.toMatchObject({ enabled: true });
  });

  it("says when this phone couldn't keep the key, and stays open", async () => {
    keeping = () => {
      throw new Error("This phone can't keep it.");
    };
    answers.push([200, { flow: FLOW, resendIn: 0 }], [200, { key: KEY }]);
    await shown();
    await go("rui@example.com");
    await go("123456");
    const problem = (await shown()).find(
      ({ props }) => props.accessibilityLiveRegion === "assertive"
    )?.props.children;
    expect(problem).toMatchObject({
      props: { text: "This phone can't keep it." },
    });
    expect([opened, left, phone.onboarding]).toStrictEqual([[], 0, []]);
  });

  describe("by an invite for one person that asks for the code", () => {
    const codeTo = "r•••@example.com";
    const own = { ...by, codeTo, name: "Rui", owner: "Bia" };
    const NOT_YOURS =
      "Se esse endereço não for o seu, peça outro convite a quem te chamou.";

    beforeEach(() => {
      answers = [[200, own]];
    });

    it("says where the code goes, then takes it, the name, and in", async () => {
      const first = await texts();
      expect(first).toContain("%@ te chamou pro time|Ana");
      expect(first).toContain("You join as a Member.");
      expect(first).toContain("Confirme seu e-mail");
      expect(first).toContain(
        `Vamos enviar um código para %@ e confirmar que é você.|${codeTo} ${NOT_YOURS}`
      );
      await expect(piece("BigField")).resolves.toBeUndefined();
      await expect(piece("BigButton")).resolves.toMatchObject({
        enabled: true,
        title: "Receber código",
      });
      answers = [
        [200, { flow: FLOW, resendIn: 30 }],
        [200, proved],
        [200, { key: KEY }],
      ];
      await go();
      expect(await texts()).toContain(
        `Se %@ pode entrar aqui, um código de 6 dígitos está a caminho. Ele vale por 10 minutos.|${codeTo} ${NOT_YOURS}`
      );
      // To that address only, and not before the server lets another go.
      const others = (await shown()).filter(
        ({ type }) => type === "QuietButton"
      );
      expect(others.map(({ props }) => props.title)).toStrictEqual([
        "Daqui a pouco dá para pedir outro",
      ]);
      await go("123456");
      await expect(piece("BigField")).resolves.toMatchObject({ value: "Rui" });
      await go();
      expect(said()).toStrictEqual([
        {
          do: "email",
          invite: "AbCdEfGhIjKlMnOpQrStUv",
          lang: "en",
          platform: "android",
        },
        expect.objectContaining({ code: "123456", do: "code", flow: FLOW }),
        expect.objectContaining({ do: "join", person: "Rui" }),
      ]);
      expect([kept.length, opened.length, phone.onboarding.length]).toEqual([
        1, 1, 1,
      ]);
    });

    it("sends one code for two quick taps", async () => {
      answers.push([200, { flow: FLOW, resendIn: 30 }]);
      const button = await piece("BigButton");
      button?.onClick?.();
      button?.onClick?.();
      await shown();
      expect(said()).toHaveLength(1);
    });

    it("asks for another code from the name, and never for another email", async () => {
      answers.push([200, { flow: FLOW, resendIn: 0 }], [200, proved]);
      await shown();
      await go();
      await go("123456");
      await expect(
        piece("QuietButton", "Usar outro e-mail")
      ).resolves.toBeUndefined();
      (await piece("QuietButton", "Pedir outro código"))?.onClick?.();
      expect(await texts()).toContain("Confirme seu e-mail");
    });

    it("says that it stopped in the words of an invite for one", async () => {
      answers.push([410, { error: "invite" }]);
      await shown();
      await go();
      const over = await texts();
      expect(over).toContain("Este convite não vale mais");
      expect(over).toContain(
        "Ele já foi usado, passou de 7 dias ou foi cancelado. Peça um link novo a quem te chamou."
      );
    });

    it("takes the whole email of who may be in, after an answer that was lost", async () => {
      answers.push(
        [200, { flow: FLOW, resendIn: 0 }],
        [200, proved],
        [500, {}],
        [400, { error: "join", message: "It is over." }],
        [410, { error: "invite" }],
        [200, { flow: FLOW, resendIn: 0 }],
        [200, { key: KEY }]
      );
      await shown();
      await go();
      await go("123456");
      await go();
      await go();
      expect(await texts()).toContain("Confirme seu e-mail");
      await go();
      await expect(piece("BigField")).resolves.toMatchObject({
        placeholder: "E-mail",
        value: "",
      });
      await go("rui@example.com");
      expect(said().at(-1)).not.toHaveProperty("invite");
      await go("123456");
      expect([kept.length, phone.onboarding]).toStrictEqual([1, []]);
    });
  });

  it("asks only for a name by an invite for one person", async () => {
    answers = [
      [200, { name: "Rui", owner: "Bia", role: "member" }],
      [200, { key: KEY }],
    ];
    expect(await texts()).toContain("%@ te chamou pro time|Bia");
    await expect(piece("BigField")).resolves.toMatchObject({ value: "Rui" });
    await go();
    expect(said()).toStrictEqual([
      { code: "AbCdEfGhIjKlMnOpQrStUv", name: "Rui" },
    ]);
    expect([kept.length, phone.onboarding.length]).toStrictEqual([1, 1]);
  });
});
