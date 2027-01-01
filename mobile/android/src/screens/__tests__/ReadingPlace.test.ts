import { createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { Message } from "../../core/Models";
import { placeName, ReadingPlaces } from "../../core/ReadingPlaces";
import type { KeptPlaces } from "../../core/ReadingPlaces";
import { MessageList } from "../Chat";
import { clearScreen, drawsAgain, onScreen } from "./onScreen";

// The list of a conversation, on a phone that measures and scrolls: every row 100 tall, the screen 500. Which place is
// kept and where it opens again are the core's (ReadingPlaces.test.ts, ReturnPlace.test.ts).
const ROW = 100;
const SCREEN = 500;

const phone = vi.hoisted(() => ({
  away: new Set<(state: string) => void>(),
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
  ...named("ActivityIndicator", "FlatList", "Pressable", "Text", "View"),
  AppState: {
    addEventListener: (_: string, heard: (state: string) => void) => {
      phone.away.add(heard);
      return { remove: () => phone.away.delete(heard) };
    },
  },
  Easing: { bezier: () => null },
  Keyboard: { dismiss: () => null },
  Platform: { OS: "android" },
  RefreshControl: "RefreshControl",
}));
vi.mock("react-native-safe-area-context", () => ({}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-haptics", () => ({}));
vi.mock("../../app/Help", () => ({ Help: {} }));
vi.mock("../../app/Nav", () => ({
  Route: {},
  useTabShown: () => phone.shown,
}));
vi.mock("../../app/ReadAloud", () => ({}));
vi.mock("../../app/Store", () => ({ useStore: () => phone.store }));
vi.mock("../../ui/Components", () => ({}));
vi.mock("../../ui/Design", () => ({
  ...named("Icon"),
  BubbleShape: class {},
  Icons: {},
}));
vi.mock("../../ui/L10n", () => ({ t: (text: string) => text }));
vi.mock("../../ui/Presence", () => ({}));
vi.mock("../../ui/Scaffolds", () => ({}));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({}),
}));
vi.mock("../../ui/When", () => ({ When: {} }));
vi.mock("../AgentPanels", () => ({}));
vi.mock("../AgentTest", () => ({}));
vi.mock("../Artifacts", () => ({}));
vi.mock("../Channels", () => ({}));
vi.mock("../Proposals", () => ({}));
vi.mock("../Replies", () => named("FinishedWork", "GoingReplies"));
vi.mock("../TalkComposer", () => ({}));
vi.mock("../TalkText", () => ({}));

interface ListProps {
  CellRendererComponent: (props: object) => { props: CellProps };
  data: Message[];
  onContentSizeChange: (width: number, height: number) => void;
  onLayout: (event: object) => void;
  onScroll: (event: object) => void;
  onScrollBeginDrag: (event: object) => void;
  ref: { current: object | null };
  style: { opacity: number };
}
interface CellProps {
  onLayout: (event: object) => void;
}

let kept: KeptPlaces | null;
let all: Message[];
let whole: Set<string>;
let asks: { answer: (came: boolean) => void; through: string }[];
let root: string | null;
/** Where the list is, from the top of its content. */
let top: number;
/** Every place the list was at while it could be seen. */
let seen: number[];

const message = (n: number, author = "p"): Message =>
  Message.decode({
    at: n,
    author: { id: author, kind: "person" },
    conversationId: "c",
    id: `m${n}`,
    text: `words of ${n}`,
  });
const range = (from: number, to: number): Message[] =>
  Array.from({ length: to - from + 1 }, (_, i) => message(from + i));
const settled = async (): Promise<void> => {
  await new Promise((done) => {
    setTimeout(done);
  });
};
const pieces = (): ReturnType<typeof onScreen> =>
  onScreen(
    createElement(MessageList, { all, conversationId: "c", threadRootId: root })
  );
const list = (): ListProps =>
  pieces().find(({ type }) => type === "FlatList")
    ?.props as unknown as ListProps;
const scrolled = (to: number): void => {
  const { data, onScroll } = list();
  const content = data.length * ROW;
  top = Math.max(0, Math.min(to, content - SCREEN));
  onScroll({
    nativeEvent: {
      contentOffset: { y: top },
      contentSize: { height: content },
      layoutMeasurement: { height: SCREEN },
    },
  });
};
const drag = (to: number): void => {
  list().onScrollBeginDrag({ nativeEvent: { contentOffset: { y: top } } });
  scrolled(to);
};
/** The phone draws, measures, runs what waits for the next frame, and draws again until nothing changes. */
const show = async (): Promise<void> => {
  let before: string[] = [];
  for (let i = 0; i < 6 || drawsAgain(); i += 1) {
    const props = list();
    props.ref.current = {
      scrollToEnd: () => {
        scrolled(Number.POSITIVE_INFINITY);
      },
      scrollToIndex: () => null,
      scrollToOffset: ({ offset }: { offset: number }) => {
        scrolled(offset);
      },
    };
    props.onLayout({ nativeEvent: { layout: { height: SCREEN } } });
    const ids = props.data.map(({ id }) => id);
    if (ids.join() !== before.join()) {
      // What was on the screen stays there while others come in above (maintainVisibleContentPosition).
      const above = before[0] === undefined ? 0 : ids.indexOf(before[0]);
      top += Math.max(0, above) * ROW;
      before = ids;
      props.onContentSizeChange(0, props.data.length * ROW);
      // The height of the whole can be told a frame before where each row is.
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await settled();
      if (list().style.opacity === 1) {
        seen.push(top);
      }
      for (const [n, item] of props.data.entries()) {
        const cell = props.CellRendererComponent({ item });
        cell.props.onLayout({
          nativeEvent: { layout: { height: ROW, y: n * ROW } },
        });
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- one frame after the other
    await settled();
    if (list().style.opacity === 1) {
      seen.push(top);
    }
  }
};
const topMessage = (): string | undefined =>
  list().data[Math.floor(top / ROW)]?.id;
const button = (): (() => void) | undefined =>
  pieces().find(
    ({ props }) =>
      (props as { accessibilityLabel?: string }).accessibilityLabel ===
      "Ir para o fim da conversa"
  )?.props.onPress;
const close = (): void => {
  onScreen(null);
  top = 0;
  seen = [];
};
const places = (): ReadingPlaces => phone.store.places as ReadingPlaces;
const stoppedAt = (n: number, next = n + 1): void => {
  places().keep(places().visit(placeName("c", root)), {
    at: n,
    id: `m${n}`,
    next: `m${next}`,
    offset: -30,
  });
};
/** A search came for this message. The list is in no tab here. */
const sought = (id: string): void => {
  (phone.store.focusMessages as Map<undefined, string>).set(undefined, id);
};
const appOpens = (): void => {
  phone.store = {
    conversation: () => null,
    focusMessages: new Map(),
    isMine: ({ id }: { id: string }) => id === "me",
    latest: null,
    launch: (work: () => Promise<unknown>) => void work(),
    loaded: true,
    phase: "live",
    places: new ReadingPlaces("s", {
      kept,
      person: "me",
      save: (now) => {
        kept = now;
      },
    }),
    loadBackTo: async (_: string, through: string) =>
      await new Promise<boolean>((answer) => {
        asks.push({ answer, through });
      }),
    wholeHistory: whole,
  };
};

beforeEach(() => {
  clearScreen();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    setTimeout(run);
  });
  phone.away.clear();
  phone.shown = true;
  kept = null;
  root = null;
  top = 0;
  seen = [];
  asks = [];
  whole = new Set(["c"]);
  all = range(1, 100);
  appOpens();
});

describe("a conversation opens", () => {
  test("at its end the first time, and for who left it there", async () => {
    await show();
    expect([topMessage(), new Set(seen)]).toStrictEqual([
      "m96",
      new Set([4500]),
    ]);
    expect(button()).toBeUndefined();
    close();
    expect(kept).toBeNull();
  });

  test("where the person stopped, also after the app closes, and is never seen anywhere else", async () => {
    await show();
    drag(2030);
    expect(topMessage()).toBe("m71");
    close();
    expect(kept?.places).toStrictEqual([
      ["chat/c", { at: 71, id: "m71", next: "m72", offset: -30 }],
    ]);
    clearScreen();
    appOpens();
    await show();
    expect([topMessage(), new Set(seen)]).toStrictEqual([
      "m71",
      new Set([2030]),
    ]);
    // Read no further, the place is still that one.
    close();
    expect(kept?.places[0]?.[1].id).toBe("m71");
  });

  test("further up than the last fifty, with all of the messages from there on", async () => {
    stoppedAt(10);
    await show();
    expect([topMessage(), list().data[0]?.id, asks]).toStrictEqual([
      "m10",
      "m10",
      [],
    ]);
  });

  test("in a thread, by the same rule", async () => {
    root = "m1";
    stoppedAt(80);
    await show();
    expect([topMessage(), top % ROW]).toStrictEqual(["m80", 30]);
    drag(3000);
    close();
    expect(kept?.places.map(([name]) => name)).toStrictEqual(["thread/c/m1"]);
  });

  test("on what a search looks for, and not where the person stopped", async () => {
    stoppedAt(60);
    sought("m90");
    await show();
    expect(topMessage()).toBe("m96");
    expect(asks).toStrictEqual([]);
  });
});

describe("the message it went back to", () => {
  /** The rows above it take their real height, and push it down. */
  const pushed = (): void => {
    const { CellRendererComponent, data } = list();
    const n = data.findIndex(({ id }) => id === "m71");
    CellRendererComponent({ item: data[n] }).props.onLayout({
      nativeEvent: { layout: { height: ROW, y: n * ROW + 40 } },
    });
  };

  test("stays where it was while the rows around it settle, unless the person scrolls", async () => {
    stoppedAt(71);
    await show();
    expect(top).toBe(2030);
    pushed();
    expect(top).toBe(2070);
    drag(1000);
    pushed();
    expect(top).toBe(1000);
  });
});

describe("when the place is further back than what is here", () => {
  beforeEach(() => {
    whole.clear();
    stoppedAt(20);
    all = range(51, 100);
  });

  test("the server is asked for it, the list is seen meanwhile, and it goes there", async () => {
    await show();
    expect(asks.map(({ through }) => through)).toStrictEqual(["m20"]);
    expect([topMessage(), list().style.opacity]).toStrictEqual(["m51", 1]);
    all = range(15, 100);
    asks[0]?.answer(true);
    await show();
    expect([topMessage(), top % ROW]).toStrictEqual(["m20", 30]);
  });

  test("who scrolls while it is looked for stays where they are, and that is their place now", async () => {
    await show();
    drag(3000);
    all = range(15, 100);
    asks[0]?.answer(true);
    await show();
    expect(topMessage()).toBe("m81");
    close();
    expect(kept?.places[0]?.[1].id).toBe("m81");
  });

  test("with too few messages here to scroll, a new one doesn't take the person to the end", async () => {
    all = range(98, 100);
    await show();
    scrolled(0);
    all = range(98, 104);
    await show();
    expect(topMessage()).toBe("m98");
  });

  test("with no answer nothing is decided: the place stays kept, and is asked for again when the line is back", async () => {
    await show();
    phone.store.phase = "offline";
    asks[0]?.answer(false);
    await show();
    expect(asks).toHaveLength(1);
    phone.away.forEach((heard) => {
      heard("background");
    });
    expect(kept?.places[0]?.[1].id).toBe("m20");
    phone.store.phase = "live";
    await show();
    expect(asks.map(({ through }) => through)).toStrictEqual(["m20", "m20"]);
    close();
    expect(kept?.places[0]?.[1].id).toBe("m20");
  });

  test("the one after it is asked for when it is gone, and with neither it opens at the end", async () => {
    await show();
    asks[0]?.answer(true);
    await show();
    expect(asks.map(({ through }) => through)).toStrictEqual(["m20", "m21"]);
    asks[1]?.answer(true);
    await show();
    expect([topMessage(), asks]).toStrictEqual(["m96", expect.any(Array)]);
    expect(asks).toHaveLength(2);
  });

  test("a search on this list goes first too", async () => {
    await show();
    sought("m60");
    await show();
    all = range(15, 100);
    asks[0]?.answer(true);
    await show();
    expect(topMessage()).toBe("m51");
  });

  test("a notice about it goes first, and the place found later moves nobody", async () => {
    await show();
    places().notice("c", null);
    phone.store.latest = { name: "chat/c" };
    await show();
    expect(topMessage()).toBe("m96");
    all = range(15, 100);
    asks[0]?.answer(true);
    await show();
    expect(topMessage()).toBe("m96");
    close();
    expect(kept).toBeNull();
  });
});

describe("on the list that is open", () => {
  test("a notice about it takes it to the end, and one about another doesn't", async () => {
    await show();
    drag(2030);
    phone.store.latest = { name: "chat/d" };
    await show();
    expect(topMessage()).toBe("m71");
    places().notice("c", null);
    phone.store.latest = { name: "chat/c" };
    await show();
    expect(topMessage()).toBe("m96");
    // Read again from there, it has a place again.
    drag(1000);
    close();
    expect(kept?.places[0]?.[1].id).toBe("m61");
  });

  test("a new message leaves who is reading where they are, with a way to the end", async () => {
    await show();
    drag(2030);
    all = range(1, 101);
    await show();
    expect([topMessage(), list().data[0]?.id]).toStrictEqual(["m71", "m51"]);
    button()?.();
    await show();
    expect([topMessage(), button()]).toStrictEqual(["m97", undefined]);
  });

  test("a new message follows who is at the end, and takes there who wrote it", async () => {
    await show();
    all = range(1, 101);
    await show();
    expect(topMessage()).toBe("m97");
    drag(1000);
    all = [...range(1, 101), message(102, "me")];
    await show();
    expect(topMessage()).toBe("m98");
  });

  test("the place is kept when the phone puts the app away, and when another screen covers it", async () => {
    await show();
    drag(2030);
    phone.away.forEach((heard) => {
      heard("active");
    });
    expect(kept).toBeNull();
    phone.away.forEach((heard) => {
      heard("background");
    });
    expect(kept?.places[0]?.[1].id).toBe("m71");
    drag(1000);
    phone.shown = false;
    pieces();
    expect([kept?.places[0]?.[1].id, phone.away.size]).toStrictEqual([
      "m61",
      0,
    ]);
  });
});
