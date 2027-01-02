import { createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { placeName } from "../../core/ReadingPlaces";
import {
  clearScreen,
  drawsAgain,
  onScreen,
  spoken,
} from "../../screens/__tests__/onScreen";
import type { Piece } from "../../screens/__tests__/onScreen";
import type * as Today from "../../screens/Today";
import { useCovers } from "../../ui/Over";
import { Route } from "../Nav";
import type { Nav } from "../Nav";
import { Notifications } from "../Notifications";
import { RootView } from "../Root";
import type { Server } from "../Servers";
import type { Store } from "../Store";
import { storage } from "./phone";

// The tabs, their stacks, the conversations in them and the Store are the app's: only the phone, the line and the
// other screens are invented. Every screen in a stack stays alive under another one and in a tab not shown, with what it
// was showing (Root.tsx, TabStack).
const ROW = 100;
const SCREEN = 500;

const app = vi.hoisted(() => ({
  answer: (_method: string, _params: Record<string, unknown>): unknown => null,
  asked: [] as unknown[],
  /** Times the keyboard was sent away. */
  dismissed: 0,
  hear: (_: unknown): unknown => null,
  heard: new Set<(state: string) => void>(),
  nav: null as unknown,
  sought: [] as (string | undefined)[],
  store: null as unknown,
  /** Today is drawn too: the other tests have nothing in the first tab. */
  today: false,
}));
const named = vi.hoisted(
  () =>
    (...names: string[]): Record<string, string> =>
      Object.fromEntries(names.map((name) => [name, name]))
);
vi.mock("../Secrets", () => ({ protectedForms: () => ({ read: () => null, write: () => {} }) }));
vi.mock("../../screens/OpenRoutine", () => ({ OpenRoutine: "OpenRoutine" }));
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../screens/__tests__/onScreen")).hooks,
}));
vi.mock("react-native", async () => {
  const listens = { addListener: () => ({ remove: () => null }) };
  return {
    ...(await import("./phone")),
    ...named(
      "ActivityIndicator",
      "FlatList",
      "Modal",
      "Pressable",
      "RefreshControl",
      "ScrollView",
      "Text",
      "View"
    ),
    Animated: {
      Value: class {
        interpolate = () => null;
        setValue = () => null;
      },
      View: "Animated.View",
      timing: () => ({ start: () => null }),
    },
    AppState: {
      addEventListener: (_: string, heard: (state: string) => void) => {
        app.heard.add(heard);
        return { remove: () => app.heard.delete(heard) };
      },
    },
    BackHandler: { addEventListener: () => ({ remove: () => null }) },
    Easing: { bezier: () => null, cubic: null, out: () => null },
    Keyboard: {
      ...listens,
      dismiss: () => {
        app.dismissed += 1;
      },
    },
    Linking: {},
    useWindowDimensions: () => ({ height: SCREEN, width: 400 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock(
  "@react-native-async-storage/async-storage",
  async () => await import("./phone")
);
vi.mock("expo-application", () => ({}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-crypto", async () => await import("./phone"));
vi.mock("expo-file-system", async () => await import("./phone"));
vi.mock("expo-haptics", () => ({
  AndroidHaptics: {},
  performAndroidHapticsAsync: async () => {
    await Promise.resolve();
  },
}));
vi.mock("expo-linking", () => ({}));
vi.mock("expo-notifications", async () => await import("./phone"));
vi.mock("../../core/Link", async () => {
  const { decodeWith } = await import("../../core/Models");
  return {
    Link: class {
      static Failure = { Refused: class {}, SignedOut: class {} };
      incoming = (hear: (i: unknown) => unknown) => {
        app.hear = hear;
        return () => null;
      };
      viewing = async () => await Promise.resolve(true);
      stop = () => null;
      call = async (method: string, a?: unknown, b?: unknown) => {
        const typed =
          typeof a === "function" ||
          typeof (a as { decode?: unknown } | undefined)?.decode === "function";
        const type = typed ? a : b;
        const answer = await Promise.resolve(
          app.answer(
            method,
            typed ? {} : ((a ?? {}) as Record<string, unknown>)
          )
        );
        return type === undefined
          ? answer
          : decodeWith(answer as never, type as never);
      };
    },
  };
});
vi.mock("../Account", () => ({ useAccountLook: () => null }));
vi.mock("../Brand", () => ({
  brand: { erase: () => null },
  useServerBrand: () => undefined,
}));
vi.mock("../Help", () => ({ Help: {} }));
vi.mock("../Links", () => ({ Links: {} }));
vi.mock("../ReadAloud", () => ({
  stopReading: () => null,
  useReading: () => false,
}));
vi.mock("../TabBar", () => ({
  ...named("TabBar"),
  emphasized: (text: string) => text,
  markdownSafe: (text: string) => text,
}));
vi.mock("../../ui/Components", async () => ({
  ...named("AgentFace", "GroupFace", "MarkdownView", "PersonFace"),
  LocalOpenUrl: (
    await vi.importActual<{ createContext: (first: unknown) => object }>(
      "react"
    )
  ).createContext(null),
}));
vi.mock("../../ui/Design", () => ({
  ...named("BigButton", "Field", "Flow", "Icon", "IconTile", "SoftButton"),
  BubbleShape: class {},
  Icons: { AutoMirrored: { Rounded: {} }, Rounded: {} },
  card: () => ({}),
}));
vi.mock("../../ui/L10n", () => ({
  L10n: { locale: "pt-BR" },
  t: (text: string) => text,
}));
vi.mock("../../ui/Presence", () => named("Greeting", "Suggestions"));
vi.mock("../../ui/Scaffolds", async () => ({
  ...named("Empty", "Screen", "TopBar"),
  /** Over the screen while it is open, as the app's is. */
  Sheet: (props: object) => {
    useCovers(true);
    return createElement("Sheet", props);
  },
  SheetOverlay: (
    await vi.importActual<{ createContext: (first: unknown) => object }>(
      "react"
    )
  ).createContext(null),
  useKeyboardHeight: () => 0,
}));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  softShadow: () => ({}),
  useTheme: () => ({ agentSoft: () => "", agentText: () => "" }),
}));
vi.mock("../../ui/When", () => ({ When: {} }));
vi.mock("../../screens/Today", async (original) => {
  const { useNav } = await import("../Nav");
  const { useStore } = await import("../Store");
  const real = await original<typeof Today>();
  return {
    ...real,
    /** The first screen there is: through it, the test has what the app made. */
    TodayScreen: (props: Parameters<typeof Today.TodayScreen>[0]) => {
      app.nav = useNav();
      app.store = useStore();
      return app.today ? createElement(real.TodayScreen, props) : null;
    },
  };
});
vi.mock("../../screens/Team", () =>
  named("AgentScreen", "RoutinesScreen", "TeamScreen")
);
vi.mock("../../screens/Chats", () => named("ChatsScreen"));
vi.mock("../../screens/More", () => named("MoreScreen"));
vi.mock("../../screens/ActivityFeed", () =>
  named("ActivityFeed", "WorkSummary")
);
vi.mock("../../screens/AgentPanels", () => named("SummarySheet"));
vi.mock("../../screens/AgentTest", () => named("AgentInTestOver"));
vi.mock("../../screens/AiAccounts", () => ({}));
vi.mock("../../screens/AiLimits", () =>
  named("LimitsNearCard", "PersonLimitSheet")
);
vi.mock("../../screens/Approvals", () => ({}));
vi.mock("../../screens/Artifacts", () => named("ArtifactStrip", "ServerPage"));
vi.mock("../../screens/Channels", () => named("ChannelSettings"));
vi.mock("../../screens/Computers", () => ({}));
vi.mock("../../screens/Connectors", () => ({}));
vi.mock("../../screens/Decisions", () => named("StoreAskCard"));
vi.mock("../../screens/Documents", () => named("DocumentReview"));
vi.mock("../../screens/Home", () => named("AccessGoneBanner"));
vi.mock("../../screens/Join", () => named("NameSheet"));
vi.mock("../../screens/MemoryUsage", () => ({}));
vi.mock("../../screens/Onboarding", () => named("OnboardingFlow"));
vi.mock("../../screens/Paused", () => named("AgentsPaused", "PausedOver"));
vi.mock("../../screens/People", () => ({}));
vi.mock("../../screens/Proposals", () => named("ChatProposal", "Proposal"));
vi.mock("../../screens/Replies", () =>
  named("FinishedWork", "GoingReplies", "NoNews", "ReplyAttempts")
);
vi.mock("../../screens/Skills", () => ({}));
vi.mock("../../screens/StartFirstSteps", () => named("FirstSteps"));
vi.mock("../../screens/TalkComposer", () => named("Composer"));
vi.mock("../../screens/TalkDictation", () => ({
  rememberDictation: () => ({}),
}));
vi.mock("../../screens/TalkText", () => named("TalkText"));
vi.mock("../../screens/Wiki", () => named("WikiChangeScreen"));
vi.mock("../../screens/WikiWaiting", () => named("WikiWaitingCard"));

interface ListProps {
  CellRendererComponent: (props: object) => {
    props: { onLayout: (event: object) => void };
  };
  data: { id: string }[];
  onContentSizeChange: (width: number, height: number) => void;
  onLayout: (event: object) => void;
  onScroll: (event: object) => void;
  ref: { current: object | null };
}

const nav = (): Nav => app.nav as Nav;
const store = (): Store => app.store as Store;
const routes = (): Route[][] =>
  nav().stacks.map((stack) => stack.map(({ route }) => route));
const settled = async (): Promise<void> => {
  await new Promise((done) => {
    setTimeout(done);
  });
};
const root = createElement(RootView, {
  server: { id: "s", origin: "http://localhost", pin: null } as Server,
  switchServer: () => null,
  token: "k",
});
const lists = (pieces: Piece[]): ListProps[] =>
  pieces
    .filter(({ type }) => type === "FlatList")
    .map(({ props }) => props as unknown as ListProps);

/** The phone draws, lays every list out and scrolls it where it asks, until nothing changes. */
const show = async (): Promise<Piece[]> => {
  let pieces = onScreen(root);
  for (let i = 0; i < 6 || drawsAgain(); i += 1) {
    for (const list of lists(pieces)) {
      const height = list.data.length * ROW;
      const scrolled = (to: number): void => {
        const y = Math.max(0, Math.min(to, height - SCREEN));
        list.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height },
            layoutMeasurement: { height: SCREEN },
          },
        });
      };
      list.ref.current = {
        scrollToEnd: () => {
          scrolled(height);
        },
        scrollToIndex: ({ index }: { index: number }) => {
          app.sought.push(list.data[index]?.id);
        },
        scrollToOffset: ({ offset }: { offset: number }) => {
          scrolled(offset);
        },
      };
      list.onLayout({ nativeEvent: { layout: { height: SCREEN } } });
      list.onContentSizeChange(0, height);
      for (const [n, item] of list.data.entries()) {
        list.CellRendererComponent({ item }).props.onLayout({
          nativeEvent: { layout: { height: ROW, y: n * ROW } },
        });
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- one frame after the other
    await settled();
    pieces = onScreen(root);
  }
  return pieces;
};
const shown = async (): Promise<string[][]> =>
  lists(await show()).map(({ data }) => data.map(({ id }) => id));

const message = (id: string, at: number, threadId?: string): object => ({
  at,
  author: { id: "p", kind: "person" },
  conversationId: "c",
  id,
  text: id,
  ...(threadId === undefined ? {} : { threadId }),
});
/** One more than a conversation no screen has open keeps, one of them a reply to the first. */
const older = [
  ...Array.from({ length: 1000 }, (_, i) => message(`m${i}`, 1 + i / 1000)),
  message("r0", 3, "m0"),
];

/** The phone put away and taken out again, on a new line, which brings a whole state. */
const awayAndBack = async (): Promise<void> => {
  for (const heard of app.heard) {
    heard("background");
  }
  await app.hear({ kind: "down" });
  await show();
  app.asked = [];
  await app.hear({ client: "y", kind: "hello" });
  await show();
};

beforeEach(async () => {
  clearScreen();
  storage.clear();
  storage.set("app:ai-consent-s", "true");
  app.heard.clear();
  app.asked = [];
  app.sought = [];
  app.today = false;
  app.dismissed = 0;
  vi.stubGlobal("__DEV__", false);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    setTimeout(run);
  });
  app.answer = (method, params) => {
    if (method === "snapshot") {
      return {
        agents: [{ id: "a", name: "Ana" }],
        conversations: [{ id: "c", kind: "channel", name: "c" }],
        messages: [message("last", 11)],
        since: { c: 10 },
        you: "me",
      };
    }
    if (method === "olderMessages") {
      app.asked.push(params);
      return { messages: older, since: 0 };
    }
    return method === "agentReplies" ? [] : null;
  };
  await show();
  await app.hear({ client: "x", kind: "hello" });
  await show();
  expect(store().phase).toBe("live");
  await store().loadOlder("c");
  expect(store().messages.size).toBe(1002);
});

describe("a phone put away and taken out again", () => {
  test("leaves a conversation as it was under another screen, and where the person was in it", async () => {
    const place = { at: 1.5, id: "m500", next: "m501", offset: -30 };
    store().places.keep(store().places.visit(placeName("c", null)), place);
    nav().tab = 1;
    nav().open(Route.Chat("c"));
    const [before] = await shown();
    expect(before?.[0]).toBe("m500");

    nav().open(Route.Agent("a"));
    await show();
    expect(store().onScreen).toStrictEqual([]);
    await awayAndBack();
    nav().back();
    await expect(shown()).resolves.toStrictEqual([before]);
    nav().back();
    await show();
    expect(store().places.of(placeName("c", null))).toStrictEqual(place);
  });

  test("leaves a conversation as it was in another tab", async () => {
    nav().open(Route.Chat("c"), 1);
    nav().tab = 1;
    const before = await shown();
    nav().tab = 0;
    await show();
    await awayAndBack();
    expect([store().messages.size, store().wholeHistory.has("c")]).toEqual([
      1002,
      true,
    ]);
    nav().tab = 1;
    await expect(shown()).resolves.toStrictEqual(before);
  });

  test("leaves an old thread in another tab showing the thread, not the whole channel", async () => {
    nav().open(Route.Thread("c", "m0"), 2);
    nav().tab = 2;
    await expect(shown()).resolves.toStrictEqual([["m0", "r0"]]);
    nav().tab = 0;
    await show();
    await awayAndBack();
    await expect(shown()).resolves.toStrictEqual([["m0", "r0"]]);
  });

  test("keeps no more of one that no tab has open any more, and reads none of it again", async () => {
    nav().open(Route.Chat("c"), 1);
    nav().open(Route.Thread("c", "m0"), 1);
    nav().tab = 1;
    await show();
    nav().back();
    await show();
    await awayAndBack();
    expect([store().messages.size, app.asked.length]).toEqual([1002, 1]);
    nav().back();
    await show();
    await awayAndBack();
    expect([[...store().messages.keys()], app.asked]).toEqual([["last"], []]);
    expect(store().wholeHistory.has("c")).toBe(false);
  });
});

describe("what was asked for in a tab that is not the one shown any more", () => {
  /** Long enough for a list to go to what a search came for. */
  const gone = async (): Promise<Piece[]> => {
    await show();
    await new Promise((done) => {
      setTimeout(done, 300);
    });
    return await show();
  };

  test("opens there, and is drawn and read only once the person gets to it", async () => {
    const read: unknown[] = [];
    const others = app.answer;
    app.answer = (method, params) => {
      if (method === "markRead") {
        read.push(params);
      }
      return method === "snapshot"
        ? {
            agents: [],
            conversations: [
              { id: "d", kind: "channel", name: "d", unread: 3 },
            ],
            messages: [],
            you: "me",
          }
        : others(method, params);
    };
    await app.hear({ client: "y", kind: "hello" });
    nav().tab = 1;
    nav().open(Route.Agent("a"));
    store().go(Route.Chat("d"), 2);
    const fields = (pieces: Piece[]): number =>
      pieces.filter(({ type }) => type === "Composer").length;
    expect(fields(await show())).toBe(0);
    expect([nav().tab, routes()]).toStrictEqual([
      1,
      [[], [Route.Agent("a")], [Route.Chat("d")], []],
    ]);
    expect([store().onScreen, read]).toStrictEqual([[], []]);

    nav().tab = 2;
    expect(fields(await show())).toBe(1);
    expect([store().onScreen, read]).toStrictEqual([
      ["d"],
      [{ conversationId: "d" }],
    ]);
  });

  test("opens each in its own tab when two come together, and in the one shown without a tab", async () => {
    nav().tab = 3;
    store().go(Route.Agent("a"), 2);
    store().go(Route.Chat("c"), 0);
    store().go(Route.Routines);
    await show();
    expect([nav().tab, routes()]).toStrictEqual([
      3,
      [[Route.Chat("c")], [], [Route.Agent("a")], [Route.Routines]],
    ]);
    expect(store().toOpen).toStrictEqual([]);
  });

  test("is the message that a search found, and the same conversation in the tab shown stays as it is", async () => {
    nav().tab = 1;
    nav().open(Route.Chat("c"));
    const before = await shown();
    await store().openHit("c", "m3", 0);
    await store().openHit("c", "r0", 2);
    await gone();
    await expect(shown()).resolves.toStrictEqual(before);
    expect([nav().tab, app.sought]).toStrictEqual([1, []]);
    expect(routes()).toStrictEqual([
      [Route.Chat("c")],
      [Route.Chat("c")],
      [Route.Thread("c", "m0")],
      [],
    ]);

    nav().tab = 0;
    const [found] = lists(await gone());
    expect(found?.data[0]?.id).toBe("m3");
    expect(app.sought).toStrictEqual(["m3"]);
    nav().tab = 2;
    await gone();
    expect(app.sought).toStrictEqual(["m3", "r0"]);
    expect(store().focusMessages.size).toBe(0);
  });

  test("gives its place to a notice that the person taps before they see it", async () => {
    nav().tab = 2;
    await show();
    await store().openHit("c", "m3", 1);
    await show();
    Notifications.opening = { conversation: "c", server: "s" };
    await gone();
    expect([nav().tab, routes()[1], app.sought]).toStrictEqual([
      1,
      [Route.Chat("c")],
      [],
    ]);
    const [list] = lists(await gone());
    expect(list?.data.at(-1)?.id).toBe("last");
    expect(list?.data[0]?.id).toBe("m951");
  });

  test("is a favorite message, when it was not on this phone yet", async () => {
    await awayAndBack();
    expect([...store().messages.keys()]).toStrictEqual(["last"]);
    store().favorites = [["c", "m3"]];
    nav().tab = 2;
    nav().open(Route.Chat("c"));
    const inside = (node: unknown): Record<string, unknown>[] => {
      if (Array.isArray(node)) {
        return node.flatMap(inside);
      }
      const props = (node as { props?: Record<string, unknown> } | null)?.props;
      return props === undefined ? [] : [props, ...inside(props.children)];
    };
    const bar = (await show()).find(({ type }) => type === "TopBar")?.props;
    const press = (node: unknown, name: string): void => {
      (
        inside(node).find((props) => typeof props[name] === "function")?.[
          name
        ] as () => void
      )();
    };
    press((bar as { actions?: unknown }).actions, "openFavorites");
    const row = onScreen(root)
      .map(({ props }) => props as Record<string, unknown>)
      .find(
        ({ data, renderItem }) =>
          typeof renderItem === "function" &&
          (data as unknown[][])[0]?.[1] === "m3"
      );
    let bring: (older: unknown) => void = () => null;
    const others = app.answer;
    app.answer = async (method, params) =>
      method === "olderMessages"
        ? await new Promise((done) => {
            bring = done;
          })
        : others(method, params);
    press(
      (row?.renderItem as (row: object) => unknown)({ item: ["c", "m3"] }),
      "onPress"
    );
    await settled();
    nav().tab = 1;
    nav().open(Route.Agent("a"));
    await show();
    bring({ messages: older, since: 0 });
    await gone();
    expect([nav().tab, routes()[1], app.sought]).toStrictEqual([
      1,
      [Route.Agent("a")],
      [],
    ]);
    nav().tab = 2;
    await gone();
    expect(app.sought).toStrictEqual(["m3"]);
  });
});

describe("what Today asks for", () => {
  let sent: unknown[] = [];
  let bring: (answer: unknown) => void = () => null;
  /** The button with this text, on the screen itself or in the sheet over it. */
  const press = (pieces: Piece[], text: string, inSheet = false): void => {
    const [button] = pieces
      .filter(
        ({ props, type, within }) =>
          type === "Text" &&
          props.children === text &&
          within.some((over) => over.type === "Sheet") === inSheet
      )
      .flatMap(({ within }) => within.findLast(({ props }) => props.onPress) ?? []);
    expect(button, text).toBeDefined();
    button?.props.onPress?.();
  };
  /** The field for the team, or the one of the sheet over it. */
  const field = async (
    inSheet = false
  ): Promise<{
    onDone: () => void;
    onValueChange: (text: string) => void;
    value: string;
  }> => {
    const pieces = await show();
    return pieces.find(
      ({ type, within }) =>
        type === "Field" &&
        within.some((over) => over.type === "Sheet") === inSheet
    )?.props as never;
  };
  const closeSheet = async (): Promise<void> => {
    const pieces = await show();
    pieces.find(({ type }) => type === "Sheet")?.props.onDismiss?.();
  };

  beforeEach(async () => {
    app.today = true;
    sent = [];
    const others = app.answer;
    app.answer = async (method, params) => {
      if (method === "snapshot") {
        return {
          agents: [{ id: "a", name: "Ana" }],
          conversations: [{ id: "c", kind: "channel", name: "c" }],
          inbox: {
            questions: [
              {
                agentId: "a",
                conversationId: "c",
                id: "q",
                state: "open",
                text: "When?",
              },
            ],
          },
          messages: [],
          you: "me",
        };
      }
      if (method !== "openDm" && method !== "sendMessage") {
        return others(method, params);
      }
      sent.push([method, params.text]);
      return await new Promise((done) => {
        bring = done;
      });
    };
    await app.hear({ client: "y", kind: "hello" });
    await show();
  });

  describe.each([
    {
      answers: ["d"],
      ask: async () => {
        press(await show(), "Seu time está livre");
      },
      what: "the conversation of the team's line",
    },
    {
      answers: ["d", null],
      ask: async () => {
        (await field()).onValueChange("Plan it");
        (await field()).onDone();
      },
      what: "the conversation of a request from the field",
    },
  ])("$what", ({ answers, ask }) => {
    const answered = async (): Promise<void> => {
      for (const answer of answers) {
        // oxlint-disable-next-line no-await-in-loop -- one request after the other
        await show();
        bring(answer);
      }
      await show();
    };
    beforeEach(ask);

    test("opens there when the person went to another tab, and they stay where they are", async () => {
      nav().tab = 1;
      nav().open(Route.Agent("a"));
      await answered();
      expect([nav().tab, routes()]).toStrictEqual([
        1,
        [[Route.Chat("d")], [Route.Agent("a")], [], []],
      ]);
      expect(store().onScreen).toStrictEqual([]);

      nav().tab = 0;
      await show();
      expect(store().onScreen).toStrictEqual(["d"]);
    });

    test("opens in front of who is still there, or is back", async () => {
      nav().tab = 1;
      await show();
      nav().tab = 0;
      await answered();
      expect([nav().tab, routes()]).toStrictEqual([
        0,
        [[Route.Chat("d")], [], [], []],
      ]);
      expect(store().onScreen).toStrictEqual(["d"]);
    });

    test("opens behind the sheet that the person opened since, where they go on writing", async () => {
      press(await show(), "Responder");
      (await field(true)).onValueChange("On Friday");
      await answered();
      expect((await field(true)).value).toBe("On Friday");
      expect([app.dismissed, routes()[0]]).toStrictEqual([
        0,
        [Route.Chat("d")],
      ]);

      await closeSheet();
      const after = await show();
      expect(after.some(({ type }) => type === "Sheet")).toBe(false);
      expect([nav().tab, store().onScreen]).toStrictEqual([0, ["d"]]);
    });
  });

  test("sends the keyboard away when the sheet opened since is closed again", async () => {
    (await field()).onValueChange("Plan it");
    (await field()).onDone();
    press(await show(), "Responder");
    await closeSheet();
    await show();
    bring("d");
    await show();
    bring(null);
    await show();
    expect([app.dismissed, routes()[0]]).toStrictEqual([1, [Route.Chat("d")]]);
  });

  test.each([
    ["another tab, where the keyboard stays up", 1, 0],
    ["Today, where it goes away", 0, 1],
  ])(
    "goes once and leaves the field, with the person in %s",
    async (_, tab, dismissed) => {
      (await field()).onValueChange("Plan it");
      (await field()).onDone();
      nav().tab = tab;
      await show();
      bring("d");
      expect((await field()).value).toBe("Plan it");
      bring(null);
      expect((await field()).value).toBe("");
      expect([sent, app.dismissed]).toStrictEqual([
        [
          ["openDm", undefined],
          ["sendMessage", "Plan it"],
        ],
        dismissed,
      ]);
    }
  );

  // A notice leaves the sheet up, over the tab that it goes to.
  test.each([
    {
      answer: async () => {
        press(await show(), "Responder");
      },
      under: [],
      what: "Today",
    },
    {
      answer: async () => {
        nav().open(Route.Inbox);
        press(await show(), "When?");
      },
      under: [Route.Inbox],
      what: "the list of what needs you",
    },
  ])(
    "opens from the sheet that answers a question of $what in the tab the sheet is of, and takes whoever taps there",
    async ({ answer, under }) => {
      await answer();
      await show();
      Notifications.opening = { conversation: "c", server: "s" };
      await show();
      expect([nav().tab, routes()[1]]).toStrictEqual([1, [Route.Chat("c")]]);
      press(await show(), "Abrir a conversa", true);
      const after = await show();
      expect(after.some(({ type }) => type === "Sheet")).toBe(false);
      expect([nav().tab, routes()]).toStrictEqual([
        0,
        [[...under, Route.Chat("c")], [Route.Chat("c")], [], []],
      ]);
    }
  );
});

test("a change of the wiki opens as one that waits only from what needs this person", async () => {
  for (const waiting of [true, false]) {
    nav().open(Route.WikiChange("w", waiting));
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const pieces = await show();
    expect(
      pieces.findLast(({ type }) => type === "WikiChangeScreen")?.props
    ).toMatchObject({ id: "w", waiting });
  }
});

test("that an agent is in test stands over the field with what else moves there, right in the conversation", async () => {
  const others = app.answer;
  app.answer = (method, params) =>
    method === "snapshot"
      ? {
          agents: [{ id: "a", name: "Ana", testing: true }],
          conversations: [{ id: "d", kind: "dm", name: "a" }],
          messages: [],
          you: "me",
        }
      : others(method, params);
  await app.hear({ client: "y", kind: "hello" });
  nav().tab = 1;
  nav().open(Route.Chat("d"));
  const pieces = await show();
  const [notice, request] = ["AgentInTestOver", "ChatProposal"].map((name) =>
    pieces.find(({ type }) => type === name)
  );
  expect(notice?.props).toMatchObject({ agent: { id: "a" } });
  // Where it is counts from the view it is in: with one of its own, it would never move.
  const [around, all] = [notice, request].map((piece) =>
    piece?.within.findLast(({ type }) => type === "View")
  );
  expect(around).toBeDefined();
  expect(around).toBe(all);
});

describe("a thread whose first message is not on this phone", () => {
  const GONE = "Essa mensagem não está mais aqui.";
  const DOUBT = "Não consegui abrir esta thread.";
  const words = (pieces: Piece[]): string[] =>
    spoken(pieces.filter(({ type }) => type === "Text"));
  const has = (pieces: Piece[], ...types: string[]): string[] =>
    types.filter((name) => pieces.some(({ type }) => type === name));
  const field = (pieces: Piece[]): unknown =>
    (
      pieces.find(({ type }) => type === "Composer")?.props as
        | { standing?: string }
        | undefined
    )?.standing;
  const deleted = async (...ids: string[]): Promise<void> => {
    await app.hear({
      event: { conversationId: "c", ids, kind: "messagesRemoved" },
      kind: "event",
    });
    await settled();
  };
  /** What opens the summary, in the bar. */
  const summaryButton = (pieces: Piece[]): (() => void) | undefined => {
    const inside = (node: unknown): Piece["props"][] => {
      if (Array.isArray(node)) {
        return node.flatMap(inside);
      }
      const props = (node as { props?: Piece["props"] } | null)?.props;
      return props === undefined ? [] : [props, ...inside(props.children)];
    };
    const bar = pieces.find(({ type }) => type === "TopBar")?.props;
    return inside((bar as { actions?: unknown } | undefined)?.actions).find(
      (props) =>
        (props as { accessibilityLabel?: string }).accessibilityLabel ===
        "Resumo"
    )?.onPress;
  };
  let threads: Record<string, unknown>[] = [];
  let thread: () => unknown = () => [];

  beforeEach(() => {
    threads = [];
    thread = () => [];
    const others = app.answer;
    app.answer = (method, params) => {
      if (method !== "threadMessages") {
        return others(method, params);
      }
      threads.push(params);
      return thread();
    };
    nav().tab = 1;
  });

  test("never shows the channel in its place, and says that the message is no longer here", async () => {
    nav().open(Route.Thread("c", "m0"));
    await expect(shown()).resolves.toStrictEqual([["m0", "r0"]]);
    await deleted("m0", "r0");
    const pieces = await show();
    expect(lists(pieces)).toStrictEqual([]);
    expect(words(pieces)).toContain(GONE);
    expect(has(pieces, "ChatProposal", "PausedOver", "ReplyAttempts")).toEqual(
      []
    );
    expect(field(pieces)).toBe("gone");
    // The server just said so: there is nothing to ask.
    expect(threads).toStrictEqual([]);
    nav().back();
    await show();
    expect(nav().stacks[1]).toStrictEqual([]);
  });

  test("closes its summary, and offers none", async () => {
    nav().open(Route.Thread("c", "m0"));
    summaryButton(await show())?.();
    expect(has(await show(), "SummarySheet")).toStrictEqual(["SummarySheet"]);
    await deleted("m0", "r0");
    const pieces = await show();
    expect(has(pieces, "SummarySheet")).toStrictEqual([]);
    expect(summaryButton(pieces)).toBeUndefined();
  });

  test("brings the thread when only this phone didn't have it", async () => {
    thread = () => [message("old", 0.5), message("reply", 0.6, "old")];
    nav().open(Route.Thread("c", "old"));
    await expect(shown()).resolves.toStrictEqual([["old", "reply"]]);
    expect(threads).toStrictEqual([{ rootId: "old" }]);
  });

  test("says that it is no longer here only once the server answered", async () => {
    let bring: (messages: unknown) => void = () => null;
    thread = async () =>
      await new Promise((done) => {
        bring = done;
      });
    nav().open(Route.Thread("c", "old"));
    const waiting = await show();
    expect([lists(waiting), words(waiting)]).toStrictEqual([[], []]);
    expect(has(waiting, "ActivityIndicator")).toStrictEqual([
      "ActivityIndicator",
    ]);
    bring([]);
    await settled();
    expect(words(await show())).toStrictEqual([GONE]);
  });

  test("asks again when a whole state came before the answer", async () => {
    let bring: (messages: unknown) => void = () => null;
    thread = async () =>
      await new Promise((done) => {
        bring = done;
      });
    nav().open(Route.Thread("c", "old"));
    await show();
    await app.hear({ client: "y", kind: "hello" });
    await settled();
    thread = () => [message("old", 0.5)];
    bring([]);
    await expect(shown()).resolves.toStrictEqual([["old"]]);
    expect(threads).toHaveLength(2);
  });

  test.each([
    [
      "failed",
      (): never => {
        throw new Error("no answer");
      },
    ],
    ["said that it is gone", (): unknown[] => []],
  ])(
    "asks again when a whole state came after the server %s, before the screen was drawn",
    async (_, first) => {
      thread = first;
      nav().open(Route.Thread("c", "old"));
      onScreen(root);
      await settled();
      expect(threads).toHaveLength(1);
      // Put away, the phone draws nothing.
      await app.hear({ kind: "down" });
      thread = () => [message("old", 0.5)];
      await app.hear({ client: "y", kind: "hello" });
      await settled();
      await expect(shown()).resolves.toStrictEqual([["old"]]);
      expect(threads).toHaveLength(2);
    }
  );

  test("stays in doubt when the server fails, and tries again when asked", async () => {
    thread = () => {
      throw new Error("no answer");
    };
    nav().open(Route.Thread("c", "old"));
    const failed = await show();
    expect(words(failed)).toStrictEqual([DOUBT, "Tentar novamente"]);
    expect([lists(failed), field(failed)]).toStrictEqual([[], "unsure"]);
    thread = () => [message("old", 0.5)];
    failed
      .find(
        ({ props }) =>
          typeof props.onPress === "function" && props.children !== undefined
      )
      ?.props.onPress?.();
    await expect(shown()).resolves.toStrictEqual([["old"]]);
  });

  test("stays in doubt with no line, and asks when it is back", async () => {
    await app.hear({ kind: "down" });
    nav().open(Route.Thread("c", "old"));
    const pieces = await show();
    expect(words(pieces)).toContain(DOUBT);
    expect(words(pieces)).not.toContain("Tentar novamente");
    expect([lists(pieces), threads]).toStrictEqual([[], []]);
    thread = () => [message("old", 0.5)];
    await app.hear({ client: "y", kind: "hello" });
    await expect(shown()).resolves.toStrictEqual([["old"]]);
  });

  test("shows the thread again when its first message comes back", async () => {
    nav().open(Route.Thread("c", "m0"));
    await show();
    await deleted("m0", "r0");
    expect(words(await show())).toContain(GONE);
    const { Message } = await import("../../core/Models");
    await app.hear({
      event: { kind: "message", message: Message.decode(message("m0", 1) as never) },
      kind: "event",
    });
    await expect(shown()).resolves.toStrictEqual([["m0"]]);
  });
});
