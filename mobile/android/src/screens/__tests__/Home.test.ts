import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Servers } from "../../app/Servers";
import { Http } from "../../core/Http";
import type { HttpRequest, HttpResponse } from "../../core/Http";
import type { Pairing } from "../../core/Pairing";
import { Home } from "../Home";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

const phone = vi.hoisted(() => ({
  arrived: null as string | null,
  /** Whether a tap now decides a request in the conversation that is open. */
  decides: (): boolean => false,
  opening: null as { server: string } | null,
  switchServer: () => {},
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
vi.mock("react-native", () => {
  const moves = () => ({ start: () => {}, stop: () => {} });
  return {
    ...named("ActivityIndicator", "Modal", "Pressable", "ScrollView"),
    ...named("Text", "View"),
    Animated: {
      Value: class {
        interpolate = () => 0;
      },
      View: "Animated.View",
      spring: moves,
      timing: moves,
    },
    AppState: {},
    BackHandler: { addEventListener: () => ({ remove: () => {} }) },
    Easing: { bezier: () => 0 },
    Keyboard: {},
    Linking: {},
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Platform: { OS: "android" },
    useWindowDimensions: () => ({ height: 800, width: 400 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => await Promise.resolve(""),
    setItem: async () => {
      await Promise.resolve();
    },
  },
}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("../../app/Secrets", () => ({ forgetForms: vi.fn() }));
vi.mock("../../app/Brand", () => ({ brand: {}, spaceName: () => null }));
vi.mock("../../app/Help", () => ({ Help: { whereToConnect: "" } }));
vi.mock("../../app/Links", () => ({
  Links: {
    set arrived(url: string | null) {
      phone.arrived = url;
    },
    debugPair: null,
  },
  useArrived: () => phone.arrived,
}));
vi.mock("../../app/Notifications", () => ({ useOpening: () => phone.opening }));
vi.mock("../../app/Root", async () => {
  const { useSettled } = await import("../../ui/Over");
  return {
    RootView: ({ switchServer }: { switchServer: () => void }) => {
      phone.switchServer = switchServer;
      phone.decides = useSettled("a request");
      return null;
    },
  };
});
vi.mock("../../app/Servers", () => ({
  redeemErrorWords: () => "",
  useServers: ({ list }: Servers) => list,
}));
vi.mock("../../ui/Components", () => named("AgentFace"));
vi.mock("../../ui/Design", () => ({
  ...named("BigButton", "Headline", "Icon", "IconTile", "QuietButton"),
  ...named("SoftButton"),
  Icons: {},
}));
vi.mock("../../ui/L10n", () => ({
  t: (text: string, ...said: unknown[]) => [text, ...said].join("|"),
}));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  useTheme: () => ({}),
}));
vi.mock("../Join", () => named("InviteSheet"));
vi.mock("../StartPieces", () => ({
  ...named("ProductOnBlob", "ProductTile"),
  pullUp: () => {},
  reduceMotion: () => true,
}));
vi.mock("../StartScanner", () => named("StartScanner"));

const CODE = "c".repeat(32);
const NEWER = "d".repeat(32);
const linkTo = (host: string, code = CODE): string =>
  `tucano://connect?url=${encodeURIComponent(`https://${host}`)}&code=${code}`;
const LINK = linkTo("acme.example");
const OTHER = linkTo("other.example");
const ADDRESS = "Conectar ao servidor em %@?|acme.example";
const OTHER_ADDRESS = "Conectar ao servidor em %@?|other.example";
const WARNING =
  "Esse link dá acesso a um servidor: quem tem o link controla os agentes de lá. Conecte só se foi você quem criou esse servidor ou se confia em quem mandou.";
const CALLS_ITSELF =
  "O servidor diz que se chama “%@”. Quem cuida dele escolhe esse nome, então confira o endereço.|Acme Works";
const WAIT = "Conectando ao seu servidor…";
const BUTTONS = ["Cancelar", "Conectar"];
const WAY_BACK = "popos://sign-in-return?from=nowhere";

const isIn = (piece: Piece, type: string): boolean =>
  piece.within.some((around) => around.type === type);

describe("a connection link from outside", () => {
  let asked: HttpRequest[];
  let answers: (response: Partial<HttpResponse>) => void;
  let used: Pairing[];
  let connected: () => void;
  let refused: () => void;
  // The clock of a phone never goes back, as a new one for each test would.
  let clock = 0;
  const servers = {
    add: async (link: Pairing) => {
      used.push(link);
      await new Promise<void>((resolve, reject) => {
        connected = resolve;
        refused = () => {
          reject(new Error("used"));
        };
      });
      return { id: "acme" };
    },
    // One is open already, and its page is under the question.
    list: [{ id: "home", originText: "https://home.example" }],
    token: () => "p_key",
  } as unknown as Servers;

  const home = (): Piece[] => onScreen(createElement(Home, { servers }));
  const inQuestion = (): Piece[] =>
    home().filter((piece) => piece.type === "Text" && isIn(piece, "Modal"));
  // What the person reads in the question over the screen, or nothing.
  const question = (): string[] =>
    inQuestion()
      .map(({ props }) => String(props.children))
      .filter((words) => !BUTTONS.includes(words));
  const button = (title: string): (() => void) => {
    const press = inQuestion()
      .find(({ props }) => props.children === title)
      ?.within.findLast(({ type }) => type === "Pressable")?.props.onPress;
    if (press === undefined) {
      throw new Error(`No ${title} on screen`);
    }
    return press;
  };
  // Whether the wait is over the screen, with nothing to tap under it.
  const waits = (): boolean =>
    home().some(
      ({ props, within }) =>
        props.children === WAIT &&
        within.some(
          (around) =>
            (around.props as { pointerEvents?: string }).pointerEvents ===
            "auto"
        )
    );
  const settles = async (ms = 0): Promise<void> => {
    home();
    await vi.advanceTimersByTimeAsync(ms);
    home();
  };
  const arrives = async (link: string): Promise<void> => {
    phone.arrived = link;
    await settles();
  };
  // A question takes no answer before there was time to read it.
  const READING = 600;
  const opens = async (link: string): Promise<void> => {
    await arrives(link);
    await settles(READING);
  };
  const says = (name: string, custom = true): void => {
    answers({
      status: 200,
      text: JSON.stringify({ custom, name }),
      type: "application/json",
    });
  };

  beforeEach(async () => {
    vi.stubGlobal("__DEV__", false);
    vi.useFakeTimers();
    clock += 60_000;
    vi.advanceTimersByTime(clock);
    clearScreen();
    [phone.arrived, phone.opening] = [null, null];
    [asked, used] = [[], []];
    Http.setDefault({
      request: async (request) => {
        asked.push(request);
        return await new Promise<HttpResponse>((resolve) => {
          answers = (response) => {
            resolve({
              bytes: new Uint8Array(),
              status: 0,
              text: "",
              ...response,
            });
          };
        });
      },
      stream: async () => await Promise.reject(new Error("No stream here")),
    });
    await settles();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Http.setDefault(null);
  });

  it("asks nothing of its address before the yes, nor after a no", async () => {
    await opens(LINK);
    await settles(5000);
    expect(question()).toStrictEqual([ADDRESS, WARNING]);
    button("Cancelar")();
    await settles(5000);
    expect([question(), asked, used]).toStrictEqual([[], [], []]);
  });

  it("is not answered by a tap that comes just as it opens, and says so with no server to say it", async () => {
    const IGNORED =
      "Toque ignorado: a pergunta tinha acabado de aparecer. Confira e toque de novo.";
    await arrives(LINK);
    button("Conectar")();
    await settles(150);
    button("Cancelar")();
    await settles();
    expect(question()).toStrictEqual([ADDRESS, WARNING, IGNORED]);
    expect([asked, used]).toStrictEqual([[], []]);
    await settles(450);
    button("Conectar")();
    await settles();
    expect([question(), asked.length]).toStrictEqual([[], 1]);
  });

  it("has the server's name in a second question, before its code is used", async () => {
    await opens(LINK);
    button("Conectar")();
    await settles();
    expect([question(), waits()]).toStrictEqual([[], true]);
    says("Acme Works");
    await settles(600);
    expect(question()).toStrictEqual([ADDRESS, CALLS_ITSELF]);
    expect(waits()).toBe(false);
    expect(asked.map(({ url }) => url)).toStrictEqual([
      "https://acme.example/brand.json",
    ]);
    expect(JSON.stringify(asked)).not.toContain(CODE);
    expect(used).toStrictEqual([]);
    await settles(READING);
    button("Conectar")();
    await settles();
    expect([question(), waits()]).toStrictEqual([[], true]);
    expect(used.map(({ code, origin }) => [origin, code])).toStrictEqual([
      ["https://acme.example", CODE],
    ]);
    connected();
    await settles();
    expect(waits()).toBe(false);
  });

  it("connects after the first yes when there is no name to ask about", async () => {
    await opens(LINK);
    button("Conectar")();
    await settles();
    says("Plik", false);
    await settles();
    expect([question(), waits(), used.length]).toStrictEqual([[], true, 1]);
  });

  it("uses nothing after a no to the name, and can be opened again", async () => {
    await opens(LINK);
    button("Conectar")();
    says("Acme Works");
    await settles(600);
    await settles(READING);
    button("Cancelar")();
    await settles(5000);
    expect([question(), waits(), used]).toStrictEqual([[], false, []]);
    await opens(LINK);
    expect(question()).toStrictEqual([ADDRESS, WARNING]);
    button("Conectar")();
    await settles();
    expect(asked).toHaveLength(2);
  });

  it("is not answered twice by a double tap", async () => {
    await opens(LINK);
    const yes = button("Conectar");
    yes();
    yes();
    says("Acme Works");
    for (let tenths = 0; tenths < 5; tenths += 1) {
      await settles(100);
      expect([question(), waits()]).toStrictEqual([[], true]);
    }
    await settles(100);
    // One that the busy phone handles only now is still the first question's.
    yes();
    await settles();
    expect(question()).toStrictEqual([ADDRESS, CALLS_ITSELF]);
    expect([asked.length, used]).toStrictEqual([1, []]);
  });

  it("keeps its place when another one arrives", async () => {
    await opens(LINK);
    button("Conectar")();
    await opens(linkTo("other.example"));
    expect([question(), waits()]).toStrictEqual([[], true]);
    says("Acme Works");
    await settles(600);
    await opens(linkTo("other.example"));
    expect(question()).toStrictEqual([ADDRESS, CALLS_ITSELF]);
    button("Conectar")();
    await settles();
    expect(used.map(({ origin }) => origin)).toStrictEqual([
      "https://acme.example",
    ]);
  });

  // They cover the whole app and are no window of their own: the conversation is under them, as it was.
  describe.each([
    [
      "an invite the person leaves",
      async () => {
        await opens(
          "popos://connect?url=https%3A%2F%2Fthird.example&invite=i123456789012345"
        );
        home()
          .find(({ type }) => type === "InviteSheet")
          ?.props.onDismiss?.();
      },
    ],
    [
      "the camera, with the conversation opened under it by a notification",
      async () => {
        phone.switchServer();
        home()
          .find(({ props }) => props.title === "Ler QR code")
          ?.props.onClick?.();
        await settles();
        phone.opening = { server: "home" };
        await settles(5000);
        const { close } = home().find(({ type }) => type === "StartScanner")
          ?.props as { close: () => void };
        close();
      },
    ],
    [
      "the wait, once connected",
      async () => {
        await opens(LINK);
        button("Conectar")();
        await settles();
        says("Plik", false);
        await settles(5000);
        expect(waits()).toBe(true);
        connected();
      },
    ],
  ])("after %s", (_, leaves) => {
    it("takes no tap on what was under it, until it is a tap of its own", async () => {
      await settles(5000);
      expect(phone.decides()).toBe(true);
      await leaves();
      await settles();
      expect([question(), waits()]).toStrictEqual([[], false]);
      await settles(150);
      expect(phone.decides()).toBe(false);
      await settles(450);
      expect(phone.decides()).toBe(true);
    });
  });

  it("lets go of a service's way back after a no to the name", async () => {
    await opens(LINK);
    button("Conectar")();
    says("Acme Works");
    await settles(600);
    await opens(WAY_BACK);
    expect(question()).toStrictEqual([ADDRESS, CALLS_ITSELF]);
    button("Cancelar")();
    await settles();
    expect(question()).toContain("Não deu pra terminar a entrada");
  });

  describe("while the question about another one is open", () => {
    beforeEach(async () => {
      await opens(LINK);
      await opens(OTHER);
    });

    it("leaves it as it is, and is asked about after a no", async () => {
      expect(question()).toStrictEqual([ADDRESS, WARNING]);
      button("Cancelar")();
      await settles();
      expect(question()).toStrictEqual([OTHER_ADDRESS, WARNING]);
      // This one just opened too, in the same place.
      button("Conectar")();
      await settles(READING);
      expect([question()[0], asked, used]).toStrictEqual([
        OTHER_ADDRESS,
        [],
        [],
      ]);
      button("Cancelar")();
      await settles(5000);
      expect([question(), asked, used]).toStrictEqual([[], [], []]);
    });

    it("gets nothing of a yes, which is to the address in the question", async () => {
      button("Conectar")();
      await settles();
      expect(asked.map(({ url }) => url)).toStrictEqual([
        "https://acme.example/brand.json",
      ]);
      says("Plik", false);
      await settles(5000);
      expect(used.map(({ origin }) => origin)).toStrictEqual([
        "https://acme.example",
      ]);
      expect([question(), waits()]).toStrictEqual([[], true]);
      connected();
      await settles();
      expect(question()).toStrictEqual([OTHER_ADDRESS, WARNING]);
      expect([asked.length, used.length]).toStrictEqual([1, 1]);
    });

    it("waits for the person to read what a service's way back had to say", async () => {
      button("Conectar")();
      await settles();
      says("Plik", false);
      await settles();
      await arrives(WAY_BACK);
      expect(question()).toStrictEqual([]);
      connected();
      await settles(5000);
      expect(question()[0]).toBe("Não deu pra terminar a entrada");
      button("OK")();
      await settles();
      expect(question()).toStrictEqual([OTHER_ADDRESS, WARNING]);
    });

    it("gives its turn to the last one that comes, also an invite", async () => {
      await opens(
        "popos://connect?url=https%3A%2F%2Fthird.example&invite=i123456789012345"
      );
      const invite = (): Piece | undefined =>
        home().find(({ type }) => type === "InviteSheet");
      expect([question()[0], invite()]).toStrictEqual([ADDRESS, undefined]);
      button("Cancelar")();
      await settles();
      expect(question()).toStrictEqual([]);
      const { pairing } = invite()?.props as { pairing?: Pairing };
      expect(pairing?.origin).toBe("https://third.example");
    });

    it("still waits after a service's way back, which is read at once and leaves the question open", async () => {
      await opens(WAY_BACK);
      const said = question();
      expect(said.slice(0, 2)).toStrictEqual([ADDRESS, WARNING]);
      expect(said).toContain("Não deu pra terminar a entrada");
      button("OK")();
      await settles();
      expect(question()).toStrictEqual([ADDRESS, WARNING]);
      await settles(READING);
      button("Cancelar")();
      await settles();
      expect(question()).toStrictEqual([OTHER_ADDRESS, WARNING]);
    });
  });

  describe("to the server of the question that is open, with a newer code", () => {
    beforeEach(async () => {
      await opens(LINK);
      await opens(linkTo("acme.example", NEWER));
      button("Conectar")();
      await settles();
      says("Plik", false);
      await settles();
      expect(used.map(({ code }) => code)).toStrictEqual([CODE]);
    });

    it("is let go once the first one connects", async () => {
      connected();
      await settles(5000);
      expect([question(), waits(), used.length]).toStrictEqual([[], false, 1]);
    });

    it("can be used when the first one is refused, after the person reads that", async () => {
      refused();
      await settles(5000);
      expect(question()[0]).toBe("Não deu pra conectar");
      expect(question()).not.toContain(ADDRESS);
      button("OK")();
      await settles(READING);
      expect(question()).toStrictEqual([ADDRESS, WARNING]);
      await settles(READING);
      button("Conectar")();
      await settles();
      says("Plik", false);
      await settles();
      expect(used.map(({ code }) => code)).toStrictEqual([CODE, NEWER]);
    });
  });

  it("is asked about once when it comes twice", async () => {
    await opens(LINK);
    await opens(LINK);
    button("Cancelar")();
    await settles(5000);
    expect(question()).toStrictEqual([]);
  });
});
