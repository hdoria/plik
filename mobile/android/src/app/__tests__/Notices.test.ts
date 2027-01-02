import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { clearScreen, onScreen } from "../../screens/__tests__/onScreen";
import { RootView } from "../Root";
import type { Server } from "../Servers";

// A notice tapped: what it leaves behind (the place where the person had stopped) goes before the screen it opens is there.
interface Opening {
  conversation: string | null;
  server: string;
  thread: string | null;
}
const phone = vi.hoisted(() => ({
  did: [] as string[],
  messages: new Map<string, { conversationId: string }>(),
  opening: null as unknown,
  store: {} as Record<string, unknown>,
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
vi.mock("react-native", () => {
  const listen = () => ({ remove: () => null });
  const heard = { addEventListener: listen, addListener: listen };
  return {
    ...named("Pressable", "Text", "View"),
    Animated: {
      View: "AnimatedView",
      timing: () => ({ start: () => null }),
      Value: class {},
    },
    AppState: heard,
    BackHandler: heard,
    Easing: { cubic: null, out: () => null },
    Keyboard: heard,
    Linking: {},
    useWindowDimensions: () => ({ width: 400 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => await Promise.resolve("true") },
}));
vi.mock("../Account", () => ({ useAccountLook: () => null }));
vi.mock("../Brand", () => ({ useServerBrand: () => undefined }));
vi.mock("../Links", () => ({ Links: {} }));
vi.mock("../Notifications", () => ({
  Notifications: {
    set opening(value: unknown) {
      phone.opening = value;
    },
  },
  useOpening: () => phone.opening,
}));
vi.mock("../TabBar", () => named("TabBar"));
vi.mock("../Store", () => {
  class Store {
    conversations = [];
    routines = [];
    formDrafts = { notices: [] };
    notice = null;
    page = null;
    phase = "live";
    problem = null;
    toOpen = [];
    focusMessages = new Map();
    readonly server: unknown;
    constructor(server: unknown) {
      this.server = server;
      phone.store = this as unknown as Record<string, unknown>;
    }
    close = (): void => undefined;
    conversation = (id: string): unknown => (id === "gone" ? null : { id });
    loadOlder = async (_: string, id: string): Promise<boolean> => {
      phone.did.push(`asked for ${id}`);
      return await Promise.resolve(false);
    };
    messageById = (id: string): unknown => phone.messages.get(id) ?? null;
    openForNotice = (id: string, root: string | null): void => {
      phone.did.push(`notice of ${id} ${root ?? "itself"}`);
    };
    reload = async (): Promise<void> => {
      await Promise.resolve();
    };
    start = (): void => undefined;
    subscribe = () => (): void => undefined;
  }
  return {
    LocalStore: { Provider: "Store" },
    Store,
    useStore: () => phone.store,
  };
});
vi.mock("../../ui/Components", () => ({
  LocalOpenUrl: { Provider: "OpenUrl" },
}));
vi.mock("../../ui/Design", () => ({
  Icons: { AutoMirrored: { Rounded: {} } },
}));
vi.mock("../../ui/L10n", () => ({ t: (text: string) => text }));
vi.mock("../../ui/Scaffolds", () => ({
  SheetOverlay: { Provider: "Overlay" },
  useKeyboardHeight: () => 0,
}));
vi.mock("../../ui/Theme", () => ({ alpha: () => "", useTheme: () => ({}) }));
vi.mock("../../screens/AiAccounts", () => ({}));
vi.mock("../../screens/Computers", () => ({}));
vi.mock("../../screens/Approvals", () => ({}));
vi.mock("../../screens/Artifacts", () => ({}));
vi.mock("../../screens/Chat", () => ({
  ChatScreen: ({
    conversationId,
    threadRootId,
  }: {
    conversationId: string;
    threadRootId?: string;
  }) => {
    phone.did.push(`${conversationId} ${threadRootId ?? "itself"} on screen`);
    return null;
  },
}));
vi.mock("../../screens/Chats", () => named("ChatsScreen"));
vi.mock("../../screens/Connectors", () => ({}));
vi.mock("../../screens/Home", () => named("AccessGoneBanner"));
vi.mock("../../screens/Join", () => ({}));
vi.mock("../../screens/MemoryUsage", () => ({}));
vi.mock("../../screens/More", () => named("MoreScreen"));
vi.mock("../../screens/Onboarding", () => ({}));
vi.mock("../../screens/People", () => ({}));
vi.mock("../../screens/Skills", () => ({}));
vi.mock("../../screens/Team", () => named("TeamScreen"));
vi.mock("../../screens/Today", () => named("TodayScreen"));
vi.mock("../../screens/Wiki", () => ({}));

const server = { id: "one", origin: "https://ana.example.com" } as Server;
const show = async (): Promise<void> => {
  const root = createElement(RootView, {
    server,
    switchServer: () => null,
    token: "k",
  });
  for (let i = 0; i < 4; i += 1) {
    onScreen(root);
    // oxlint-disable-next-line no-await-in-loop -- one drawing after the other
    await new Promise((done) => {
      setTimeout(done);
    });
  }
};
const tap = async (opening: Partial<Opening>): Promise<string[]> => {
  phone.opening = {
    conversation: "c",
    server: "one",
    thread: null,
    ...opening,
  };
  await show();
  return [...new Set(phone.did)];
};

beforeEach(async () => {
  vi.stubGlobal("__DEV__", false);
  clearScreen();
  phone.messages = new Map([["root", { conversationId: "c" }]]);
  phone.opening = null;
  await show();
  phone.did = [];
});

test("of a conversation, or of a thread, does away with the place there before it opens", async () => {
  expect(await tap({})).toStrictEqual([
    "notice of c itself",
    "c itself on screen",
  ]);
  phone.did = [];
  expect(await tap({ thread: "root" })).toStrictEqual([
    "c itself on screen",
    "notice of c root",
    "c root on screen",
  ]);
});

test("of a thread that is not there any more opens the conversation, at its end too", async () => {
  expect(await tap({ thread: "gone" })).toStrictEqual([
    "asked for gone",
    "notice of c itself",
    "c itself on screen",
  ]);
});

test("of another server leaves this one as it is", async () => {
  expect(await tap({ server: "two" })).toStrictEqual([]);
});
