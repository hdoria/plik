import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createElement as h } from "react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Agent, Author, Message } from "../../core/Models";
import { AgentReply } from "../../core/Replies";
import type { IconName } from "../../ui/Design";
import { isCovered, watchSystemScreens } from "../../ui/Over";
import { Problem } from "../../ui/Problem";
import { Confirm, Sheet } from "../../ui/Scaffolds";
import { followsFinger } from "../../ui/Standing";
import { AgentInTestOver } from "../AgentTest";
import { DropdownMenu, MenuItem, MessageRow } from "../Chat";
import { ChatProposal } from "../Proposals";
import { DropdownMenu as TeamMenu } from "../TeamKit";
import { clearScreen, onScreen, waits } from "./onScreen";
import type { Piece } from "./onScreen";

// The menu of a message opens at the finger, over the request that waits for a decision and the notice that the agent is
// in test. It goes at the first tap on it, and the second one of a double tap falls on what was under it, which neither
// moved nor came up. So it is with all else that closes over them, and with a screen that was over the whole conversation:
// it may go by itself, as the page of an agent that someone else deleted, right as the person taps on it. The gallery, the
// files and a page in the browser are of the phone, and all the app hears of them is that it is away and back.

const phone = vi.hoisted(() => ({
  faded: [] as (() => void)[],
  /** Tells whether the app is in front, or away under a screen of the phone. */
  says: (_: "active" | "background"): void => undefined,
  /** Whether the conversation is on screen, or under another one. */
  shown: true,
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
  Animated: {
    Value: class {
      setValue = (): void => undefined;
    },
    View: "Animated.View",
    // A sheet is out of sight when the test says so.
    parallel: () => ({
      start: (done?: () => void) => {
        if (done) {
          phone.faded.push(done);
        }
      },
    }),
    spring: () => ({ start: () => null }),
    timing: () => ({ start: () => null }),
  },
  AppState: {
    addEventListener: (_: string, hear: typeof phone.says) => {
      phone.says = hear;
      return { remove: () => null };
    },
    currentState: "active",
  },
  Easing: { bezier: () => null, cubic: null, in: () => null },
  Keyboard: { addListener: () => ({ remove: () => null }) },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  Platform: { OS: "android" },
  useWindowDimensions: () => ({ fontScale: 1, height: 800, width: 400 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-haptics", () => ({
  AndroidHaptics: {},
  performAndroidHapticsAsync: async () => {
    await Promise.resolve();
  },
}));
vi.mock("../../app/Help", () => ({ Help: {} }));
vi.mock("../../app/Nav", () => ({
  Route: {},
  useTabShown: () => phone.shown,
}));
vi.mock("../../app/ReadAloud", () => ({}));
vi.mock("../../app/Store", () => ({
  Refusal: class {},
  useStore: () => phone.store,
  useStoreRef: () => phone.store,
}));
vi.mock("../../ui/Components", () => named("AgentFace"));
vi.mock("../../ui/Design", () => ({
  ...named("Field", "Flow", "GroupLabel", "Icon", "PillButton"),
  ...named("QuietButton", "SoftButton"),
  BubbleShape: () => ({}),
  Icons: { AutoMirrored: { Rounded: {} } },
}));
vi.mock("../../ui/L10n", () => ({
  L10n: { locale: "en" },
  t: (words: string) => words,
}));
vi.mock("../../ui/Presence", () => ({}));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({}),
}));
vi.mock("../../ui/When", () => ({ When: { ago: () => "agora" } }));
vi.mock("../AgentPanels", () => named("SummarySheet"));
vi.mock("../Artifacts", () => named("ArtifactStrip"));
vi.mock("../Channels", () => named("ChannelSettings"));
vi.mock("../Replies", () => named("FinishedWork", "GoingReplies", "NoNews", "ReplyAttempts"));
vi.mock("../TalkComposer", () => named("Composer"));
vi.mock("../TalkText", () => named("TalkText"));

const IGNORED =
  "Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.";
const RELEASE = "Liberar para a equipe";

const asks = AgentReply.decode({
  agentId: "a",
  conversationId: "c",
  createdAt: 1,
  id: "asks",
  proposal: {
    createdAt: 1,
    editable: {
      args: { notes: "Before noon", title: "Call the printer" },
      tool: "create_task",
    },
    expiresAt: 9,
    id: "p",
    notes: "Before noon",
    status: "pending",
    title: "Call the printer",
    tool: "create_task",
  },
  requestId: "m",
  status: "done",
});
const testing = Agent.decode({
  handle: "lia",
  id: "lia",
  name: "Lia",
  testing: true,
});

const COPY: IconName = "content-copy";
const OUTSIDE = "";

/** The clock of the phone, which never goes back. */
let now = 0;
let open: boolean;
let did: unknown[];
let told: string[];
const close = (): void => {
  open = false;
};
const OVER: [what: string, over: () => ReactElement, words: string][] = [
  [
    "the menu of a message",
    () =>
      h(
        DropdownMenu,
        { at: { x: 40, y: 600 }, expanded: open, onDismissRequest: close },
        h(MenuItem, { icon: COPY, onClick: close, title: "Copiar" })
      ),
    "Copiar",
  ],
  [
    "a menu of the team, by a tap outside it,",
    () => h(TeamMenu, { expanded: open, onDismissRequest: close }),
    OUTSIDE,
  ],
  [
    "a sheet",
    () => h(Sheet, { onDismiss: close, title: "Resumo", visible: open }),
    "Cancelar",
  ],
  [
    "a question",
    () =>
      h(Confirm, {
        action: "Apagar",
        onConfirm: () => null,
        onDismiss: close,
        title: "Apagar o canal?",
        visible: open,
      }),
    "Apagar",
  ],
  [
    "what the app says of something that did not go through",
    () => h("Bar", null, open && h(Problem, { onGone: close, text: "Oops" })),
    "Fechar",
  ],
];

let over: () => ReactElement;
/** How long the rest of the conversation takes to draw, once. */
let slow: number;
const Rest = (): null => {
  now += slow;
  slow = 0;
  return null;
};
/** What is on screen, in a conversation where all of it was laid out where it stays. */
const shown = (): Piece[] => {
  const pieces = onScreen([
    h(AgentInTestOver, { agent: testing, key: "test" }),
    h(ChatProposal, { conversationId: "c", key: "asks", threadRootId: null }),
    h("Over", { key: "over" }, over()),
    h(Rest, { key: "rest" }),
  ]);
  const layout = { height: 120, width: 336, x: 12, y: 500 };
  for (const { props, type, within } of pieces) {
    if (within.length === 0 && (type === "View" || type === "ScrollView")) {
      props.onLayout?.({ nativeEvent: { layout } });
    }
  }
  return pieces;
};
/** What says these words does, or what is around the window that is over the rest. */
const onTap = (words: string): (() => void) => {
  const pieces = shown();
  const around = pieces.find(
    ({ props, within }) =>
      props.accessible === false && within.some(({ type }) => type === "Modal")
  );
  const button =
    (words === OUTSIDE ? around : undefined)?.props.onPress ??
    pieces.findLast(({ props }) => props.title === words)?.props.onClick ??
    pieces.find(({ props }) => props.accessibilityLabel === words)?.props
      .onPress ??
    pieces
      .findLast(
        ({ props, type }) => type === "Text" && props.children === words
      )
      ?.within.findLast(({ type }) => type === "Pressable")?.props.onPress;
  if (button === undefined) {
    throw new Error(`No ${words} on screen`);
  }
  return button;
};
const tap = (words: string): void => {
  const does = onTap(words);
  /** In a conversation under another screen there is nothing to tap. */
  expect(phone.shown).toBe(true);
  does();
  shown();
};

beforeEach(() => {
  clearScreen();
  now += 10_000;
  open = true;
  did = [];
  told = [];
  slow = 0;
  phone.faded = [];
  phone.shown = true;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  watchSystemScreens();
  phone.store = {
    agent: () => null,
    decideProposal: async (_: AgentReply, approve: boolean) => {
      did.push(approve);
      return await Promise.resolve(null);
    },
    endedProposal: () => null,
    isDeciding: () => false,
    launch: (work: () => Promise<void>) => work(),
    proposals: () => [asks],
    releaseAgent: async (id: string) => {
      did.push(id);
      return await Promise.resolve(false);
    },
    releases: () => true,
    releasing: () => false,
    sawProposal: () => null,
    serverZone: "UTC",
    showsEnds: () => () => null,
    tell: (words: string) => told.push(words),
    wordsOver: () => null,
    wordsTyped: () => null,
  };
});
afterEach(() => {
  followsFinger.onTouchEnd();
  onScreen(null);
  vi.restoreAllMocks();
});

const DECIDES: [title: string, does: unknown][] = [
  ["Aprovar", true],
  ["Recusar", false],
  [RELEASE, "lia"],
];

/** Another screen comes over the conversation, or another tab, and is gone. */
const awayAndBack = (meanwhile: () => void = () => undefined): void => {
  phone.shown = false;
  shown();
  meanwhile();
  shown();
  now += 5000;
  phone.shown = true;
  shown();
};
const LEAVES: [what: string, leaves: () => void][] = [
  ...OVER.map(([what, piece, words]): [string, () => void] => [
    `${what} closed`,
    () => {
      over = piece;
      shown();
      now += 5000;
      tap(words);
      for (const done of phone.faded) {
        done();
      }
      shown();
      expect(open).toBe(false);
    },
  ]),
  [
    "the screen that was over the conversation gone from",
    () => {
      shown();
      now += 5000;
      awayAndBack();
    },
  ],
  [
    "the screen that was there when they came gone from",
    () => {
      const { proposals, releases } = phone.store;
      Object.assign(phone.store, {
        proposals: () => [],
        releases: () => false,
      });
      awayAndBack(() => {
        Object.assign(phone.store, { proposals, releases });
      });
    },
  ],
  [
    "the gallery, or another screen of the phone, gone from",
    () => {
      shown();
      now += 5000;
      phone.says("background");
      now += 5000;
      phone.says("active");
    },
  ],
];

describe.each(LEAVES)("with %s over them", (_, leaves) => {
  beforeEach(() => {
    over = () => h("Nothing");
    leaves();
  });

  test.each(DECIDES)(
    "the second tap of a double tap, on %s, does nothing and says so",
    (title) => {
      now += 150;
      tap(title);
      expect([did, told]).toStrictEqual([[], [IGNORED]]);
      now += 449;
      tap(title);
      expect([did, told]).toStrictEqual([[], [IGNORED, IGNORED]]);
    }
  );

  test("nor does one that a busy app gets to much later", () => {
    now += 150;
    followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } });
    now += 900;
    tap("Aprovar");
    expect([did, told]).toStrictEqual([[], [IGNORED]]);
  });

  test.each(
    DECIDES.flatMap(([title, does]) => [
      { by: "a finger", does, title },
      { by: "a screen reader", does, title },
    ])
  )("a tap of its own on $title, by $by, is heard", ({ by, does, title }) => {
    now += 600;
    if (by === "a finger") {
      followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } });
      now += 80;
    }
    tap(title);
    expect([did, told]).toStrictEqual([[does], []]);
  });
});

test("a conversation that takes long to draw is back from when it is drawn, not from when that began", () => {
  over = () => h("Nothing");
  shown();
  now += 5000;
  phone.shown = false;
  shown();
  now += 5000;
  phone.shown = true;
  slow = 300;
  shown();
  now += 599;
  tap("Aprovar");
  tap(RELEASE);
  expect([did, told]).toStrictEqual([[], [IGNORED, IGNORED]]);
  now += 1;
  tap("Aprovar");
  expect(did).toStrictEqual([true]);
});

test.each([
  ["a menu", OVER[0]![1]],
  ["the bar of what did not go through", OVER.at(-1)![1]],
  ["another screen", null],
])(
  "a tap that was waiting as %s went is heard first, and does nothing",
  (_, piece) => {
    over = piece ?? (() => h("Nothing"));
    phone.shown = piece !== null;
    const approves = onTap("Aprovar");
    now += 5000;
    [open, phone.shown] = [false, true];
    waits(approves);
    shown();
    expect([did, told]).toStrictEqual([[], [IGNORED]]);
  }
);

test("a tap heard before the app is told that it is back from the gallery does nothing and says so", () => {
  over = () => h("Nothing");
  shown();
  now += 5000;
  phone.says("background");
  now += 5000;
  tap("Aprovar");
  tap(RELEASE);
  expect([did, told]).toStrictEqual([[], [IGNORED, IGNORED]]);
  now += 20;
  phone.says("active");
  now += 600;
  tap("Aprovar");
  tap(RELEASE);
  expect([did, told]).toStrictEqual([
    [true, "lia"],
    [IGNORED, IGNORED],
  ]);
});

test("with the app in two windows and no word that it is back, as one of them closes, only the first tap does nothing", () => {
  over = () => h("Nothing");
  shown();
  now += 5000;
  phone.says("background");
  now += 5000;
  tap("Aprovar");
  now += 600;
  tap("Aprovar");
  tap(RELEASE);
  expect([did, told]).toStrictEqual([[true, "lia"], [IGNORED]]);
});

test("a sheet covers the screen only while it is open", () => {
  over = () => h(Sheet, { onDismiss: () => null, visible: open });
  open = false;
  shown();
  expect(isCovered()).toBe(false);
  open = true;
  shown();
  expect(isCovered()).toBe(true);
  over = () => h("Nothing");
  shown();
  expect(isCovered()).toBe(false);
});

test("a menu that only opens takes no tap from what it is over", () => {
  [, over] = OVER[0]!;
  open = false;
  shown();
  now += 5000;
  open = true;
  shown();
  now += 150;
  tap("Aprovar");
  expect([did, told]).toStrictEqual([[true], []]);
});

// The bar of what did not go through covers only the top of the screen, where the second tap of a double one on its × falls.
describe.each(["a finger on its ×", "itself"])(
  "with that bar gone by %s",
  (by) => {
    const CLOSE = 72;
    const down = (pageY: number): void => {
      followsFinger.onTouchStartCapture({
        nativeEvent: { pageY, timestamp: now },
      });
    };
    const touch = (y: number, words: string): void => {
      down(y);
      now += 60;
      tap(words);
      followsFinger.onTouchEnd();
    };
    /** `height`: of the bar, which starts below the clock of the phone. */
    const goes = (height: number): void => {
      [, over] = OVER.at(-1)!;
      shown()
        .find(({ within }) => within.at(-1)?.type === "Bar")
        ?.props.onLayout?.({
          nativeEvent: { layout: { height, width: 400, x: 0, y: 40 } },
        });
      now += 5000;
      if (by === "itself") {
        open = false;
        shown();
      } else {
        touch(CLOSE, "Fechar");
      }
      expect(open).toBe(false);
    };

    test.each(DECIDES)(
      "a tap right after, on %s further down, is heard",
      (title, does) => {
        goes(60);
        now += 150;
        touch(600, title);
        expect([did, told]).toStrictEqual([[does], []]);
      }
    );

    test.each([
      ["where the × was", CLOSE, 60],
      ["as near it as two taps of a double one fall", CLOSE + 100, 60],
      ["where the bar was, as tall as large letters make it", 340, 300],
    ])(
      "one %s does nothing and says so, until it is a tap of its own",
      (_, y, height) => {
        goes(height);
        now += 150;
        touch(y, "Aprovar");
        expect([did, told]).toStrictEqual([[], [IGNORED]]);
        now += 390;
        touch(y, "Aprovar");
        expect([did, told]).toStrictEqual([[true], [IGNORED]]);
      }
    );

    test("one with no finger, as with a screen reader, is heard", () => {
      goes(60);
      now += 150;
      tap("Aprovar");
      expect([did, told]).toStrictEqual([[true], []]);
    });
  }
);

test("a bar gone right after a menu does not let through a tap that the menu holds back", () => {
  const [[, menu], , , , [, bar]] = OVER as [
    (typeof OVER)[number],
    unknown,
    unknown,
    unknown,
    (typeof OVER)[number],
  ];
  over = () => h("Both", null, menu(), bar());
  shown()
    .find(({ within }) => within.at(-1)?.type === "Bar")
    ?.props.onLayout?.({
      nativeEvent: { layout: { height: 60, width: 400, x: 0, y: 40 } },
    });
  now += 5000;
  // Both go with this one.
  tap("Copiar");
  now += 150;
  followsFinger.onTouchStartCapture({
    nativeEvent: { pageY: 600, timestamp: now },
  });
  tap("Aprovar");
  expect([did, told]).toStrictEqual([[], [IGNORED]]);
});

test.each([
  { archived: false, channel: false, inThread: false, serves: true },
  { archived: false, channel: false, inThread: false, serves: false },
  {
    archived: false,
    channel: false,
    inThread: false,
    replyCount: 0,
    serves: true,
  },
  { archived: false, channel: true, inThread: false, serves: true },
  { archived: false, channel: true, inThread: true, serves: true },
  { archived: true, channel: false, inThread: false, serves: true },
])(
  "thread controls on a message row (%j)",
  ({ archived, channel, inThread, replyCount = 1, serves }) => {
    const root = new Message({
      author: Author.Me,
      conversationId: "c",
      id: "root",
      text: "Question",
      threadArchivedAt: archived ? 3 : null,
    });
    const reply = root.copy({ id: "reply", text: "Answer", threadId: root.id });
    const archiveThread = vi.fn();
    const openThread = vi.fn();
    Object.assign(phone.store, {
      archiveThread,
      artifactsOf: () => [],
      conversation: () => ({ isChannel: channel }),
      isFavorite: () => false,
      isMine: () => true,
      keepsInWiki: () => false,
      lastReply: () => reply,
      name: () => "Ana",
      replies: () => replyCount,
      serves: (method: string) => serves && method === "archiveThread",
      working: [],
    });
    const row = h(MessageRow, {
      grouped: false,
      inThread,
      message: root,
      openThread,
      tail: true,
    });
    const words = (text: string): Piece | undefined =>
      onScreen(row).find(
        (piece) => piece.type === "Text" && piece.props.children === text
      );
    const button = (piece: Piece | undefined): (() => void) | undefined =>
      piece?.within.findLast((parent) => parent.type === "Pressable")?.props
        .onPress;

    expect(words("1 resposta · %@") !== undefined).toBe(channel && !inThread);
    if (archived || (channel && !inThread)) {
      button(words(archived ? "Thread arquivada" : "1 resposta · %@"))?.();
      expect(openThread).toHaveBeenCalledOnce();
    }

    const touch = { nativeEvent: { pageX: 40, pageY: 600 } };
    const rootHasThread =
      serves && !channel && !inThread && !archived && replyCount > 0;
    const more = onScreen(row).find(
      ({ props }) => props.accessibilityLabel === "Mais opções"
    );
    expect(more !== undefined).toBe(rootHasThread);

    const press = onScreen(row).find(({ type }) => type === "Pressable")?.props;
    (
      press as { onLongPress?: (e: typeof touch) => void } | undefined
    )?.onLongPress?.(touch);
    const open = button(words("Abrir a thread"));
    expect(open !== undefined).toBe(rootHasThread);
    if (open !== undefined) {
      open();
      expect(openThread).toHaveBeenCalledOnce();
      expect(words("Arquivar thread")).toBeUndefined();
      more?.props.onPress?.();
    }

    const archive = button(words("Arquivar thread"));
    expect(archive !== undefined).toBe(rootHasThread);
    if (archive !== undefined) {
      archive();
      expect(archiveThread).toHaveBeenCalledExactlyOnceWith(root, true);
    }
  }
);

// Whoever opens a window of its own over the app any other way, or a question of the system, leaves what was under it to
// the second tap.
test("all that opens over the screen is seen as it goes", () => {
  const src = path.join(import.meta.dirname, "../..");
  const opens = readdirSync(src, { encoding: "utf-8", recursive: true })
    .filter((file) => file.endsWith(".tsx"))
    .filter((file) =>
      /import \{[^}]*\b(?:Alert|Modal)\b[^}]*\} from ["']react-native["']/u.test(
        readFileSync(path.join(src, file), "utf-8")
      )
    );
  expect(opens).toStrictEqual([path.join("ui", "Over.tsx")]);
});
