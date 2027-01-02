import { createElement as h } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Agent } from "../../core/Models";
import type { JSON as Json } from "../../core/Models";
import type { OwnTexts } from "../../core/Proposals";
import { AgentReply } from "../../core/Replies";
import { followsFinger } from "../../ui/Standing";
import { AgentInTestOver } from "../AgentTest";
import { PausedOver } from "../Paused";
import { ChatProposal } from "../Proposals";
import { ReplyAttempts } from "../Replies";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

// What stands over the field of a conversation, one under the other as in Chat.tsx: that its agent is in test, the
// request that waits for a decision, that agents are paused, and the replies that failed. All of it stands on the field,
// so the first two go down when anything under them goes.

const { phone } = vi.hoisted(() => ({
  phone: { store: {} as Record<string, unknown> },
}));
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 800 }),
}));
vi.mock("../../app/Nav", () => ({ Route: {}, useTabShown: () => true }));
vi.mock("../../app/Store", () => ({
  Refusal: class {},
  useStore: () => phone.store,
  useStoreRef: () => phone.store,
}));
vi.mock("../../ui/Components", () => ({ AgentFace: "AgentFace" }));
vi.mock("../../ui/Design", () => ({
  Field: "Field",
  Icon: "Icon",
  Icons: {},
  PillButton: "PillButton",
  QuietButton: "QuietButton",
  SoftButton: "SoftButton",
  WorkingDots: "WorkingDots",
}));
vi.mock("../../ui/L10n", () => ({
  L10n: { locale: "en" },
  t: (words: string) => words,
}));
vi.mock("../../ui/Scaffolds", () => ({ Sheet: "Sheet", useKeyboardHeight: () => 0 }));
vi.mock("../../ui/Theme", () => ({ body: () => ({}), useTheme: () => ({}) }));
vi.mock("../Artifacts", () => ({ ArtifactStrip: "ArtifactStrip" }));
vi.mock("../TalkText", () => ({ TalkText: "TalkText" }));
vi.mock("../TeamKit", () => ({
  FormColumn: "FormColumn",
  FormError: "FormError",
  FormField: "FormField",
  FormSection: "FormSection",
  FormSheet: "FormSheet",
  SmallButton: "SmallButton",
  rememberHaptics: () => ({ success: () => 0 }),
}));

const IGNORED =
  "Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.";

const reply = (id: string, more: Record<string, Json>): AgentReply =>
  AgentReply.decode({
    agentId: "a",
    conversationId: "c",
    createdAt: 1,
    id,
    requestId: "m",
    ...more,
  });
const failed = (id: string): AgentReply => reply(id, { status: "failed" });
const asks = (notes: string, status = "pending"): AgentReply =>
  reply("asks", {
    proposal: {
      createdAt: 1,
      editable: {
        args: { notes, title: "Call the printer" },
        tool: "create_task",
      },
      expiresAt: 9,
      id: "p",
      notes,
      status,
      title: "Call the printer",
      tool: "create_task",
    },
    status: "done",
  });

let now: number;
let tries: AgentReply[];
let asked: AgentReply;
let paused: boolean;
/** How high the field is, with the photos and the messages not sent in it. */
let field: number;
/** How high the request is. */
let card: number;
/** The agent of the conversation, when it is in test. */
let testing: Agent | null;
/** Where each was laid out last. */
let laid: Map<string, string>;
let drawn: Piece[];
let told: string[];
let decided: boolean[];
let released: string[];
/** What the person wrote over the request. */
let own: OwnTexts | null;

const dismissals = (pieces: Piece[]): Piece[] =>
  pieces.filter(
    ({ props }) =>
      (props as { accessibilityLabel?: string }).accessibilityLabel ===
      "Dispensar"
  );
/** Lays one of them out over what is under it: as React Native does, it hears of it only when it changed. */
const lay = (piece: Piece, height: number, under: number): void => {
  const layout = { height, width: 336, x: 12, y: 700 - under - height };
  if (JSON.stringify(layout) !== laid.get(piece.type)) {
    laid.set(piece.type, JSON.stringify(layout));
    piece.props.onLayout?.({ nativeEvent: { layout } });
  }
};
const shown = (): Piece[] => {
  drawn = onScreen([
    testing && h(AgentInTestOver, { agent: testing, key: "0" }),
    h(ChatProposal, { conversationId: "c", key: "1", threadRootId: null }),
    h(PausedOver, { conversationId: "c", key: "2", threadRootId: null }),
    h(ReplyAttempts, { conversationId: "c", key: "3", threadRootId: null }),
  ]);
  const under = field + (paused ? 36 : 0) + dismissals(drawn).length * 64;
  const request = drawn.find((p) => p.type === "ScrollView");
  if (request) {
    lay(request, card, under);
  }
  // All of the notice, and not something in it: that alone moves in the conversation.
  const [notice] = drawn;
  if (testing && notice) {
    lay(notice, 120, under + (request ? card + 8 : 0));
  }
  return drawn;
};
/** Taps what is on screen, which may not have been drawn again since it was laid out. */
const tap = (title: string): void => {
  drawn.findLast((p) => p.props.title === title)?.props.onClick?.();
};
/** Time goes by, with what was laid out drawn again if it asked for it. */
const wait = (time: number): void => {
  shown();
  shown();
  now += time;
};

beforeEach(() => {
  clearScreen();
  now = 0;
  tries = [failed("r1")];
  asked = asks("Before noon");
  paused = false;
  field = 60;
  card = 200;
  testing = null;
  laid = new Map();
  told = [];
  decided = [];
  released = [];
  own = null;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  phone.store = {
    agent: () => null,
    conversation: () => null,
    decideProposal: (_: AgentReply, approve: boolean) => {
      decided.push(approve);
      return Promise.resolve(null);
    },
    endedProposal: () => null,
    isDeciding: () => false,
    launch: (work: () => Promise<void>) => work(),
    offOver: () => (paused ? "paused" : null),
    proposals: () => [asked],
    releaseAgent: (id: string) => {
      released.push(id);
      return Promise.resolve(false);
    },
    releases: () => true,
    releasing: () => false,
    replyAttempts: () => tries,
    leadOut: () => null,
    replyOver: () => null,
    sawProposal: () => 0,
    serverZone: "UTC",
    showsEnds: () => () => 0,
    tell: (words: string) => told.push(words),
    wordsOver: () => own,
    wordsTyped: () => null,
    writeOver: (_: string, texts: OwnTexts | null) => {
      own = texts;
    },
  };
});
afterEach(() => {
  followsFinger.onTouchEnd();
  vi.restoreAllMocks();
});

/** What makes the request, and the notice over it, go down. */
const LEAVES: [what: string, leaves: () => void][] = [
  [
    "the line of a reply that failed, dismissed",
    () => {
      dismissals(shown())[0]?.props.onPress?.();
    },
  ],
  [
    "the line of a reply that was asked for again",
    () => {
      tries = [];
    },
  ],
  [
    "that agents are paused",
    () => {
      paused = false;
    },
  ],
  [
    "a photo in the field",
    () => {
      field = 60;
    },
  ],
];

describe.each(LEAVES)("with %s gone from under the request", (_, leaves) => {
  beforeEach(() => {
    paused = true;
    field = 132;
    wait(600);
    const before = laid.get("ScrollView");
    leaves();
    shown();
    expect(laid.get("ScrollView")).not.toBe(before);
  });

  test.each(["Aprovar", "Recusar"])(
    "the second tap of a double tap, on %s, decides nothing and says so",
    (title) => {
      now += 100;
      tap(title);
      expect([decided, told]).toStrictEqual([[], [IGNORED]]);
      now += 499;
      tap(title);
      expect([decided, told]).toStrictEqual([[], [IGNORED, IGNORED]]);
    }
  );

  test("nor does one that a busy app gets to much later", () => {
    now += 100;
    followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } });
    now += 900;
    tap("Aprovar");
    expect([decided, told]).toStrictEqual([[], [IGNORED]]);
  });

  test("nor does it throw away what the person wrote over the request", () => {
    own = { title: "Call them" };
    shown();
    now += 100;
    tap("Desfazer minhas mudanças");
    expect([own, told]).toStrictEqual([{ title: "Call them" }, [IGNORED]]);
    now += 500;
    tap("Desfazer minhas mudanças");
    expect([own, told]).toStrictEqual([null, [IGNORED]]);
  });

  test.each([
    ["Aprovar", "a finger", true],
    ["Recusar", "a finger", false],
    ["Aprovar", "a screen reader", true],
    ["Recusar", "a screen reader", false],
  ])("a tap of its own on %s, by %s, decides", (title, by, approves) => {
    now += 600;
    if (by === "a finger") {
      followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } });
      now += 80;
    }
    tap(title);
    expect([decided, told]).toStrictEqual([[approves], []]);
  });
});

test("the request that only grew, with its buttons where they were, takes the tap", () => {
  wait(600);
  card = 260;
  shown();
  now += 100;
  tap("Aprovar");
  expect([decided, told]).toStrictEqual([[true], []]);
});

test("opened whole, it stays open and takes the tap when a line goes from under the one behind it", () => {
  asked = asks("It does not fit. ".repeat(40));
  wait(600);
  tap("Ver e aprovar");
  wait(600);
  tries = [];
  shown();
  now += 100;
  tap("Aprovar");
  expect([decided, told]).toStrictEqual([[true], []]);
});

describe("an agent in test, over how its last request ended", () => {
  const RELEASE = "Liberar para a equipe";
  let ended: AgentReply | null;
  beforeEach(() => {
    testing = Agent.decode({
      handle: "lia",
      id: "lia",
      name: "Lia",
      testing: true,
    });
    ended = asks("Before noon", "done");
    Object.assign(phone.store, {
      closeProposal: () => {
        ended = null;
      },
      endedProposal: () => ended,
      proposals: () => [],
    });
    paused = true;
    field = 132;
  });

  describe.each([
    [
      "the request, closed",
      () => {
        tap("Fechar");
      },
    ],
    ...LEAVES,
  ])("with %s gone from under it", (_, leaves) => {
    beforeEach(() => {
      wait(600);
      const before = laid.get("View");
      leaves();
      shown();
      expect(laid.get("View")).not.toBe(before);
    });

    test("is not released by the second tap of a double tap, which says so", () => {
      now += 100;
      tap(RELEASE);
      expect([released, told]).toStrictEqual([[], [IGNORED]]);
      now += 499;
      tap(RELEASE);
      expect([released, told]).toStrictEqual([[], [IGNORED, IGNORED]]);
    });

    test("nor by one that a busy app gets to much later", () => {
      now += 100;
      followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } });
      now += 900;
      tap(RELEASE);
      expect([released, told]).toStrictEqual([[], [IGNORED]]);
    });

    test.each(["a finger", "a screen reader"])(
      "is released by a tap of its own, by %s",
      (by) => {
        now += 600;
        if (by === "a finger") {
          followsFinger.onTouchStartCapture({
            nativeEvent: { timestamp: now },
          });
          now += 80;
        }
        tap(RELEASE);
        expect([released, told]).toStrictEqual([["lia"], []]);
      }
    );
  });

  test("is not released by the tap that opened the conversation", () => {
    shown();
    now += 100;
    tap(RELEASE);
    expect([released, told]).toStrictEqual([[], [IGNORED]]);
  });
});
