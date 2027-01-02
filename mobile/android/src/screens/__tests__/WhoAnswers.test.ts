import { createElement as h } from "react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { brand } from "../../app/Brand";
import { Server } from "../../app/Servers";
import { NO_CONTACT } from "../../core/Contact";
import type { Contact } from "../../core/Contact";
import { Author, Message } from "../../core/Models";
import { MessageRow } from "../Chat";
import { WhoAnswers } from "../More";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

// Where a person gets with "Ajuda e suporte", the policy, "Denunciar um problema" and the report of a message, down to
// what the phone is asked to open: who answers is of the server that is open, and with nobody the report stays here.

// The picture is required, not imported: only the phone's own bundler reads it.
vi.hoisted(() => {
  const { _extensions } = process.getBuiltinModule("node:module") as unknown as {
    _extensions: Record<string, () => void>;
  };
  _extensions[".png"] = () => undefined;
});
const phone = vi.hoisted(() => ({
  copied: [] as string[],
  /** Each address the phone was asked to open. */
  opened: [] as string[],
  /** What no app on this phone opens. */
  refuses: /^$/u,
  store: {} as Record<string, unknown>,
}));
const named = vi.hoisted(
  () =>
    (...names: string[]): Record<string, string> =>
      Object.fromEntries(names.map((name) => [name, name]))
);
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  ...named("ActivityIndicator", "FlatList", "Modal", "Pressable"),
  ...named("RefreshControl", "ScrollView", "Switch", "Text", "TextInput"),
  ...named("View"),
  Animated: { Value: class {}, View: "Animated.View" },
  AppState: { addEventListener: () => ({ remove: () => null }) },
  Easing: { bezier: () => null },
  Keyboard: { addListener: () => ({ remove: () => null }) },
  Linking: {
    openURL: async (url: string) => {
      phone.opened.push(url);
      await Promise.resolve();
      if (phone.refuses.test(url)) {
        throw new Error("No app opens it");
      }
    },
  },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  Platform: { OS: "android" },
  useWindowDimensions: () => ({ fontScale: 1, height: 800, width: 400 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock(
  "@react-native-async-storage/async-storage",
  async () => await import("../../app/__tests__/phone")
);
vi.mock(
  "expo-crypto",
  async () => await import("../../app/__tests__/phone")
);
vi.mock(
  "expo-localization",
  async () => await import("../../app/__tests__/phone")
);
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    await Promise.resolve();
    phone.copied.push(text);
    return true;
  },
}));
vi.mock("expo-device", () => ({}));
vi.mock(
  "expo-file-system",
  async () => await import("../../app/__tests__/phone")
);
vi.mock("expo-haptics", () => ({
  AndroidHaptics: {},
  performAndroidHapticsAsync: async () => {
    await Promise.resolve();
  },
}));
vi.mock("expo-image", () => named("Image"));
vi.mock("../../app/ExportFile", () => ({}));
vi.mock("../../app/Links", () => ({}));
vi.mock("../../app/Nav", () => ({ Route: {}, useTabShown: () => true }));
vi.mock("../../app/Notifications", () => ({}));
vi.mock("../../app/ReadAloud", () => ({}));
vi.mock("../../app/Secrets", () => ({ Secrets: {} }));
vi.mock("../../app/Store", () => ({
  Refusal: class {},
  useStore: () => phone.store,
  useStoreRef: () => phone.store,
}));
vi.mock("../../ui/Components", () => ({
  ...named("AgentFace", "PersonFace"),
  useOpenUrl: () => null,
}));
vi.mock("../../ui/Design", () => ({
  ...named("Field", "Flow", "GroupLabel", "Icon", "IconTile", "PillButton"),
  ...named("QuietButton", "SoftButton"),
  BubbleShape: () => ({}),
  Icons: { AutoMirrored: { Rounded: {} } },
}));
vi.mock("../../ui/Presence", () => ({ Sources: { links: () => [] } }));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  useTheme: () => ({ agent: () => "", agentText: () => "" }),
}));
vi.mock("../../ui/When", () => ({ When: { ago: () => "agora" } }));
vi.mock("../AgentPanels", () => named("SummarySheet"));
vi.mock("../Artifacts", () => named("ArtifactStrip"));
vi.mock("../Channels", () => named("ChannelSettings"));
vi.mock("../Join", () => ({}));
vi.mock("../Replies", () =>
  named("FinishedWork", "GoingReplies", "NoNews", "ReplyAttempts")
);
vi.mock("../TalkComposer", () => named("Composer"));
vi.mock("../TalkText", () => named("TalkText"));
vi.mock("../WebView", () => ({}));
vi.mock("../YouForms", () => ({}));

const ACME = new Server("one", "https://acme.example");
const OTHER = new Server("two", "https://other.example");
const HELP: Contact = {
  email: "help@acme.example",
  page: "https://help.acme.example/start",
  privacy: "/brand/legal/privacy",
};
const PUBLISHER = {
  answerHours: 48,
  privacyUrl: "https://app.example/privacy",
  supportEmail: "app@app.example",
  supportUrl: "https://app.example/help",
};
const HOLD = "Pra denunciar uma resposta ou mensagem, toque e segure nela.";

const settled = async (): Promise<void> => {
  await new Promise((done) => {
    setTimeout(done);
  });
};
/** The server opens, and says who answers there. */
const opens = async (
  { id }: Server,
  contact: Contact = NO_CONTACT
): Promise<void> => {
  await brand.renew(
    id,
    async () => await Promise.resolve({ contact, name: "Acme Works" })
  );
};
const wordsIn = (pieces: Piece[]): string[] =>
  pieces
    .filter(({ type }) => type === "Text")
    .map(({ props }) => props.children)
    .filter((words) => typeof words === "string");
const tap = (screen: ReactNode, words: string): void => {
  const button = onScreen(screen)
    .findLast(({ props, type }) => type === "Text" && props.children === words)
    ?.within.findLast(({ type }) => type === "Pressable");
  if (button?.props.onPress === undefined) {
    throw new Error(`No ${words} on screen`);
  }
  button.props.onPress();
};

let clock = 0;
/** The second tap of a double one doesn't answer what just came up. */
const unhurried = (): void => {
  vi.spyOn(performance, "now").mockImplementation(() => {
    clock += 1000;
    return clock;
  });
};

beforeEach(() => {
  clearScreen();
  phone.copied = [];
  phone.opened = [];
  phone.refuses = /^$/u;
  for (const { id } of [ACME, OTHER]) {
    brand.erase(id);
    brand.left(id);
  }
});

describe("the lines in You", () => {
  const lines = (server = ACME): string[] =>
    wordsIn(onScreen(h(WhoAnswers, { server })));
  const SUPPORT = "Ajuda e suporte";
  const POLICY = "Política de privacidade";
  const PROBLEM = "Denunciar um problema";

  test("lead to the company of the server", async () => {
    await opens(ACME, HELP);
    expect(lines()).toStrictEqual([SUPPORT, POLICY, PROBLEM, HOLD]);
    const screen = h(WhoAnswers, { server: ACME });
    for (const line of [SUPPORT, POLICY, PROBLEM]) {
      tap(screen, line);
    }
    expect(phone.opened).toStrictEqual([
      "https://help.acme.example/start",
      "https://acme.example/brand/legal/privacy",
      "mailto:help@acme.example?subject=Acme%20Works%20no%20Android&body=",
    ]);
  });

  test.each<[string, Partial<Contact>, string[]]>([
    ["only a page", { page: HELP.page }, [SUPPORT, PROBLEM, HOLD]],
    ["only an e-mail", { email: HELP.email }, [SUPPORT, PROBLEM, HOLD]],
    ["only the policy", { privacy: HELP.privacy }, [POLICY, HOLD]],
    ["nothing", {}, [HOLD]],
  ])("are only those that lead somewhere, with %s", async (_, said, left) => {
    await opens(ACME, { ...NO_CONTACT, ...said });
    expect(lines()).toStrictEqual(left);
  });

  describe("with no app on the phone for it", () => {
    const TITLE = "Não abriu neste celular";
    const COPY = "Copiar endereço";
    const screen = h(WhoAnswers, { server: ACME });
    const after = async (line: string): Promise<string[]> => {
      tap(screen, line);
      await settled();
      return wordsIn(onScreen(screen));
    };

    beforeEach(unhurried);

    test.each([SUPPORT, PROBLEM])(
      "%s says the e-mail, to copy, where there is no page",
      async (line) => {
        await opens(ACME, { ...NO_CONTACT, email: HELP.email });
        phone.refuses = /^mailto:/u;
        const words = await after(line);
        expect(words).toContain(TITLE);
        expect(words).toContain("O endereço é help@acme.example.");
        tap(screen, COPY);
        await settled();
        expect(phone.copied).toStrictEqual([HELP.email]);
        expect(phone.opened).toHaveLength(1);
        expect(wordsIn(onScreen(screen))).not.toContain(TITLE);
      }
    );

    test("a problem goes by the help page, and nothing more is said", async () => {
      await opens(ACME, HELP);
      phone.refuses = /^mailto:/u;
      await expect(after(PROBLEM)).resolves.not.toContain(TITLE);
      expect(phone.opened.slice(1)).toStrictEqual([HELP.page]);
      expect(phone.copied).toStrictEqual([]);
    });

    test("where not even the page opens, each line says its own address", async () => {
      await opens(ACME, HELP);
      phone.refuses = /./u;
      await expect(after(PROBLEM)).resolves.toContain(
        "O endereço é help@acme.example."
      );
      tap(screen, "Fechar");
      expect(phone.copied).toStrictEqual([]);
      await expect(after(SUPPORT)).resolves.toContain(
        "O endereço é https://help.acme.example/start."
      );
      tap(screen, "Fechar");
      await expect(after(POLICY)).resolves.toContain(
        "O endereço é https://acme.example/brand/legal/privacy."
      );
    });

    test("says nothing when it opens", async () => {
      await opens(ACME, HELP);
      for (const line of [SUPPORT, POLICY, PROBLEM]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one tap after the other
        await expect(after(line)).resolves.not.toContain(TITLE);
      }
      expect(phone.opened).toHaveLength(3);
    });
  });

  test("go with the access to the server, and aren't another server's", async () => {
    await opens(ACME, HELP);
    expect(lines(OTHER)).toStrictEqual([HOLD]);
    brand.erase(ACME.id);
    expect(lines()).toStrictEqual([HOLD]);
  });
});

/** As the app comes up with this publisher in config/product.json, which the repository leaves empty. */
test("the time of an answer is promised only by who publishes the app, for itself", async () => {
  vi.resetModules();
  vi.doMock("../../generated/product.json", () => ({
    default: { displayName: "Product", publisher: PUBLISHER },
  }));
  const [started, { brand: names }, screens] = await Promise.all([
    import("../More"),
    import("../../app/Brand"),
    import("./onScreen"),
  ]);
  const note = (): string | undefined =>
    wordsIn(
      screens.onScreen(h(started.WhoAnswers, { server: ACME }))
    ).findLast((words) => words.startsWith(HOLD));
  const says = async (contact: Contact): Promise<void> => {
    await names.renew(
      ACME.id,
      async () => await Promise.resolve({ contact, name: "Acme Works" })
    );
  };
  await says(NO_CONTACT);
  expect(note()).toBe(`${HOLD} A gente responde em até 48 horas.`);
  await says({ ...NO_CONTACT, email: HELP.email });
  expect(note()).toBe(HOLD);
});

describe("a report of a message", () => {
  const LONG = `Something that shouldn't be here ${"🦜".repeat(5000)}`;
  const row = h(MessageRow, {
    grouped: false,
    inThread: false,
    message: new Message({
      author: Author.Agent("lia"),
      conversationId: "c",
      id: "m1",
      text: LONG,
    }),
    openThread: () => undefined,
    tail: true,
  });
  /** A long press on the message, then "Denunciar", and what the phone answers. */
  const report = async (): Promise<string[]> => {
    const message = onScreen(row).find(
      ({ props }) => "onLongPress" in props
    )?.props as { onLongPress?: (at: unknown) => void } | undefined;
    message?.onLongPress?.({ nativeEvent: { pageX: 1, pageY: 1 } });
    tap(row, "Denunciar");
    await settled();
    return wordsIn(onScreen(row));
  };
  const COPY = "Copiar a denúncia";

  beforeEach(() => {
    unhurried();
    phone.store = {
      agent: () => ({ name: "Lia" }),
      artifactsOf: () => [],
      conversation: () => null,
      isFavorite: () => false,
      isMine: () => false,
      keepsInWiki: () => false,
      replies: () => 0,
      server: ACME,
      serves: () => false,
    };
  });

  test("opens an e-mail to the company of its server, and asks nothing more", async () => {
    await opens(ACME, HELP);
    await expect(report()).resolves.not.toContain(COPY);
    expect(phone.opened).toHaveLength(1);
    expect(phone.opened[0]).toMatch(/^mailto:help@acme\.example\?subject=/u);
    expect(phone.copied).toStrictEqual([]);
  });

  test("stays on the phone where nobody answers, with a copy to hand over", async () => {
    await opens(ACME);
    await expect(report()).resolves.toContain(
      "Não deu para saber quem recebe denúncias neste servidor. Copie a denúncia e mande para quem cuida dele."
    );
    tap(row, COPY);
    await settled();
    expect(phone.opened).toStrictEqual([]);
    expect(phone.copied).toHaveLength(1);
    expect(phone.copied[0]).toContain("\nDe: Lia\nServidor: acme.example\n");
    expect(phone.copied[0]?.endsWith(LONG)).toBe(true);
    expect(wordsIn(onScreen(row))).not.toContain(COPY);
  });

  test("is copied before the help page opens, where there is only a page, and only if the person says so", async () => {
    await opens(ACME, { ...NO_CONTACT, page: HELP.page });
    await expect(report()).resolves.toContain(
      "A ajuda fica em help.acme.example. Copie a denúncia e cole lá."
    );
    expect([phone.opened, phone.copied]).toStrictEqual([[], []]);
    tap(row, "Fechar");
    expect([phone.opened, phone.copied]).toStrictEqual([[], []]);
    await report();
    tap(row, "Copiar e abrir");
    await settled();
    expect(phone.copied).toHaveLength(1);
    expect(phone.opened).toStrictEqual([HELP.page]);
  });

  test("goes by the help page on a phone with no e-mail app", async () => {
    await opens(ACME, HELP);
    phone.refuses = /^mailto:/u;
    await expect(report()).resolves.toContain(
      "A ajuda fica em help.acme.example. Copie a denúncia e cole lá."
    );
    tap(row, "Copiar e abrir");
    await settled();
    expect(phone.copied).toHaveLength(1);
    expect(phone.opened.slice(1)).toStrictEqual([HELP.page]);
  });

  test("says who to send it to where there is only an e-mail, and no app for it", async () => {
    await opens(ACME, { ...NO_CONTACT, email: HELP.email });
    phone.refuses = /^mailto:/u;
    await expect(report()).resolves.toContain(
      "O e-mail não abriu neste celular. Copie a denúncia e mande para help@acme.example."
    );
    tap(row, COPY);
    await settled();
    expect(phone.copied).toHaveLength(1);
    expect(phone.opened).toHaveLength(1);
  });
});
