import { type ReactNode, createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { Agent } from "../../core/Models";
import type { OpeningStep } from "../../core/Preferences";
import { OnboardingFlow } from "../Onboarding";
import { type Piece, clearScreen, onScreen } from "./onScreen";

const phone = vi.hoisted(() => ({
  about: null as string | null,
  // The last to ask for it comes first, and the ones before only when it doesn't take it.
  back: (): boolean => phone.backs.findLast((back) => back()) !== undefined,
  backs: [] as (() => boolean)[],
  /** What the phone was asked to open. */
  opened: [] as string[],
  policy: null as string | null,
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
  useContext: () => null,
}));
vi.mock("react-native", () => {
  class Value {
    addListener = () => "";
    interpolate = () => 0;
    removeListener = () => null;
    setValue = () => null;
  }
  return {
    ...named(
      "ActivityIndicator",
      "Pressable",
      "ScrollView",
      "Text",
      "TextInput",
      "View"
    ),
    Animated: {
      Value,
      View: "Animated.View",
      createAnimatedComponent: (piece: unknown) => piece,
    },
    BackHandler: {
      addEventListener: (_: string, back: () => boolean) => {
        phone.backs.push(back);
        return { remove: () => null };
      },
    },
    Keyboard: {
      addListener: () => ({ remove: () => null }),
      dismiss: () => null,
    },
    Linking: {
      openURL: async (url: string) => {
        await Promise.resolve();
        phone.opened.push(url);
      },
    },
    Platform: { OS: "android" },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({}),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Rect: "Rect" }));
vi.mock("expo-haptics", () => ({}));
vi.mock("../../app/Help", () => ({
  useWays: () => ({ privacy: phone.policy }),
}));
vi.mock("../../app/Store", () => ({ useStore: () => phone.store }));
vi.mock("../../ui/Components", () =>
  named("AgentFace", "FaceStack", "PersonFace")
);
vi.mock("../../ui/Design", () => ({
  ...named("BigButton", "Field", "Headline", "Icon", "QuietButton"),
  Icons: { AutoMirrored: { Rounded: {} } },
}));
vi.mock("../../ui/L10n", () => ({ t: (text: string) => text }));
vi.mock("../../ui/Presence", () => ({ Suggestions: { examples: () => [] } }));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  lerp: () => "",
  useTheme: () => ({ agent: () => "", agentSoft: () => "", agentText: () => "" }),
}));
vi.mock("../AgentEditor", () => named("AgentEditor"));
vi.mock("../Home", () => ({ LocalServers: null }));
vi.mock("../Join", () => named("ProblemLine"));
vi.mock("../ReadyTeam", () => named("ReadyTeamStep"));
vi.mock("../StartAi", () => named("AiStep"));
vi.mock("../StartPieces", () => ({
  ...named("AnimatedVisibility", "OnboardingBar", "ProductOnBlob", "ToucanTile"),
  AnimatedContent: (props: {
    children: (state: unknown) => ReactNode;
    targetState: unknown;
  }) => props.children(props.targetState),
  BlobShape: class {},
  OnboardingMemo: {
    about: async () => phone.about,
    clear: () => null,
    clearAbout: () => {
      phone.about = null;
    },
    invited: async () => false,
  },
  animate: () => ({ start: () => null, stop: () => null }),
  listAnd: () => "",
  reduceMotion: () => true,
  shadow: () => ({}),
}));
vi.mock("../TalkDictation", () => ({
  rememberDictation: () => ({ problem: null, stop: () => null }),
}));
vi.mock("../WebView", () => ({ forgetServerPage: () => null }));

let left: [OpeningStep, boolean][];
let said: string[];
let done: () => void;

const settled = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve);
  });
const shown = async (): Promise<Piece[]> => {
  const flow = createElement(OnboardingFlow, { done, leave: () => null });
  onScreen(flow);
  await settled();
  return onScreen(flow);
};
const titles = async (): Promise<unknown[]> =>
  (await shown()).map(({ props }) => props.title);
/** Touches a button, by its title or by the words in it, as many times as said. */
const tap = async (words: string, times = 1): Promise<void> => {
  const all = await shown();
  const button =
    all.find(({ props }) => props.title === words) ??
    all
      .find(({ props }) => props.children === words)
      ?.within.findLast(({ type }) => type === "Pressable");
  const touch = button?.props.onClick ?? button?.props.onPress;
  if (touch === undefined) {
    throw new Error(`Nothing to touch says ${words}`);
  }
  for (let time = 0; time < times; time += 1) {
    touch();
  }
};

const FOUND = "Conectar";
const DEAL = "Combinado, continuar";
const TEAM = "Começar";

beforeEach(() => {
  clearScreen();
  phone.backs = [];
  left = [];
  said = [];
  done = vi.fn<() => void>();
  phone.about = null;
  phone.opened = [];
  phone.policy = null;
  phone.store = {
    agents: [],
    arrival: { agentIds: [], byId: null },
    firstSetup: { agentId: null, later: false },
    isAdmin: true,
    lacksAi: false,
    lacksFirstAgent: true,
    launch: (work: () => Promise<unknown>) => void work(),
    leftStep: async (step: OpeningStep, later: boolean) =>
      void left.push([step, later]),
    managesAgents: true,
    me: { about: "", firstName: "Mia", id: "me", name: "Mia", role: "owner" },
    needsName: false,
    get openingLacks() {
      return {
        ai: phone.store.lacksAi,
        firstAgent: phone.store.lacksFirstAgent,
        readyTeam: phone.store.readyTeam,
      };
    },
    people: [],
    phase: "live",
    readyTeam: false,
    server: { id: "one", name: "", origin: "https://popos.test", pin: null },
    settings: { workspaceName: "" },
    team: [],
    tellAbout: async (_: string, about: string) => void said.push(about),
    you: "me",
  };
});

describe("the first opening", () => {
  test("an agent left for later is told to the server, and it goes on", async () => {
    await tap(FOUND);
    await tap(DEAL);
    await tap("Depois");
    expect(left).toStrictEqual([
      ["found", false],
      ["deal", false],
      ["firstAgent", true],
    ]);
    await expect(titles()).resolves.toContain(TEAM);
  });

  test("goes past the first agent once there is one, both ways", async () => {
    await tap(FOUND);
    await tap(DEAL);
    await tap("Depois");
    await shown();
    phone.store.lacksFirstAgent = false; // made on another phone meanwhile
    phone.back();
    await expect(titles()).resolves.toContain(DEAL);
    await tap(DEAL);
    await expect(titles()).resolves.toContain(TEAM);
  });

  test("goes past the first agent when the right to make one goes, without putting it off", async () => {
    await tap(FOUND);
    await tap(DEAL);
    await shown();
    phone.store.managesAgents = false;
    await expect(titles()).resolves.toContain(TEAM);
    expect(left.at(-1)).toStrictEqual(["firstAgent", false]);
  });

  test("the agreement goes on again after coming back to it, one step at a time", async () => {
    phone.about = "Paints";
    await tap(FOUND);
    await tap(DEAL, 2);
    await shown();
    expect(said).toStrictEqual(["Paints"]);
    phone.back();
    await expect(titles()).resolves.toContain(DEAL);
    await tap(DEAL);
    await tap("Depois");
    await tap(TEAM);
    expect(left.map(([step]) => step)).toStrictEqual([
      "found",
      "deal",
      "deal",
      "firstAgent",
      "team",
    ]);
    expect(done).toHaveBeenCalledOnce();
  });

  test("a name on its way holds the step as it is, and one nobody knows of keeps what was typed", async () => {
    const asked: { fail: (why: Error) => void; name: string; save: () => void }[] = [];
    phone.store.needsName = true;
    phone.store.setMyName = (name: string) =>
      new Promise<void>((save, fail) => {
        asked.push({ fail, name, save });
      });
    const field = async (): Promise<Piece["props"] | undefined> =>
      (await shown()).find(({ type }) => type === "Field")?.props;
    await tap(FOUND);
    await tap(DEAL);
    const open = await field();
    open?.onValueChange?.("Mia Prado");
    await tap("Continuar", 2);
    open?.onValueChange?.("Mia Souza"); // before the next drawing
    const held = await field();
    expect([held?.value, held?.editable]).toStrictEqual(["Mia Prado", false]);
    phone.back();
    (await shown()).find(({ type }) => type === "OnboardingBar")?.props.back?.();
    await expect(field()).resolves.toMatchObject({ value: "Mia Prado" });

    asked[0]?.fail(new Error("Nobody knows"));
    await shown();
    await expect(field()).resolves.toMatchObject({
      editable: true,
      value: "Mia Prado",
    });
    await tap("Continuar");
    asked[1]?.save();
    await shown();
    await expect(field()).resolves.toBeUndefined();
    expect(asked.map(({ name }) => name)).toStrictEqual([
      "Mia Prado",
      "Mia Prado",
    ]);
    expect(left.map(([step]) => step)).toStrictEqual(["found", "deal", "you"]);
  });
});

describe("the policy in the agreement", () => {
  const POLICY = "Ler a política de privacidade";
  const says = async (): Promise<boolean> =>
    (await shown()).some(({ props }) => props.children === POLICY);

  test("opens the one there is, and isn't offered with none", async () => {
    await tap(FOUND);
    await expect(says()).resolves.toBe(false);
    phone.policy = "https://acme.example/brand/legal/privacy";
    await tap(POLICY);
    expect(phone.opened).toStrictEqual([phone.policy]);
  });
});

describe("the first opening with a team that came with the installation", () => {
  type Ways = Record<"back" | "done" | "gone" | "later", () => void> & {
    readonly of: number;
    readonly step: number;
  };
  const JOBS = "Depois";
  const at = async (type: string): Promise<Ways | undefined> =>
    (await shown()).find((piece) => piece.type === type)?.props as
      | Ways
      | undefined;
  const team = async (): Promise<Ways> => {
    await tap(FOUND);
    await tap(DEAL);
    const ways = await at("ReadyTeamStep");
    if (ways === undefined) {
      throw new Error("The team isn't shown");
    }
    return ways;
  };
  const steps = (): OpeningStep[] => left.map(([step]) => step);

  const jobs = async (): Promise<boolean> =>
    (await shown()).some(({ props }) => props.children === JOBS);

  beforeEach(() => {
    Object.assign(phone.store, { arrival: null, readyTeam: true });
  });

  test("shows it in place of the jobs, and once it is in asks who will talk to its first agent", async () => {
    const ways = await team();
    expect([ways.step, ways.of]).toStrictEqual([2, 3]);
    await expect(jobs()).resolves.toBe(false);
    Object.assign(phone.store, {
      lacksAi: true,
      lacksFirstAgent: false,
      readyTeam: false,
    });
    ways.done();
    const ai = await at("AiStep");
    expect([ai?.step, ai?.of]).toStrictEqual([3, 3]);
    phone.store.lacksAi = false;
    ai?.done();
    await shown();
    expect(done).toHaveBeenCalledOnce();
    expect(left).toStrictEqual([
      ["found", false],
      ["deal", false],
      ["readyTeam", false],
      ["ai", false],
    ]);
  });

  test("brought with an AI already here, nothing is left to ask", async () => {
    const ways = await team();
    Object.assign(phone.store, { lacksFirstAgent: false, readyTeam: false });
    ways.done();
    await shown();
    expect(done).toHaveBeenCalledOnce();
    await expect(at("AiStep")).resolves.toBeUndefined();
  });

  test("turned down, or chosen on another device with no agent in, the jobs come", async () => {
    const ways = await team();
    phone.store.readyTeam = false;
    ways.done();
    await expect(jobs()).resolves.toBe(true);
    await tap(JOBS);
    await shown();
    expect(done).toHaveBeenCalledOnce();
    expect(left.at(-1)).toStrictEqual(["firstAgent", true]);
  });

  test("left for later, it goes on without the jobs and without the AI", async () => {
    phone.store.arrival = { agentIds: [], byId: "you" };
    const ways = await team();
    phone.store.lacksAi = true;
    ways.later();
    await expect(titles()).resolves.toContain(TEAM);
    expect(left.at(-1)).toStrictEqual(["readyTeam", true]);
  });

  test("no longer theirs to choose, it goes on without putting anything off, and never once signed out", async () => {
    const ways = await team();
    Object.assign(phone.store, {
      lacksFirstAgent: false,
      phase: "signedOut",
      readyTeam: false,
    });
    ways.gone();
    await expect(at("ReadyTeamStep")).resolves.toBeUndefined();
    expect([steps(), vi.mocked(done).mock.calls]).toStrictEqual([
      ["found", "deal"],
      [],
    ]);
    phone.store.phase = "live";
    (await at("ReadyTeamStep"))?.gone();
    await shown();
    expect(left.at(-1)).toStrictEqual(["readyTeam", false]);
    expect(done).toHaveBeenCalledOnce();
  });

  test("the AI left for later is told to the server", async () => {
    const ways = await team();
    Object.assign(phone.store, {
      lacksAi: true,
      lacksFirstAgent: false,
      readyTeam: false,
    });
    ways.done();
    (await at("AiStep"))?.later();
    await shown();
    expect(left.at(-1)).toStrictEqual(["ai", true]);
    expect(done).toHaveBeenCalledOnce();
  });

  test("says it came before the first step is left", async () => {
    const words = async (): Promise<unknown[]> =>
      (await shown()).map(({ props }) => props.children);
    const CAME = "Um time de agentes veio com esta instalação.";
    await expect(words()).resolves.toContain(CAME);
    phone.store.readyTeam = false;
    await expect(words()).resolves.not.toContain(CAME);
  });
});

describe("the team a person meets when they arrive", () => {
  const MEET =
    "Cada agente faz uma coisa bem. Fale com eles como falaria com um colega.";
  const NONE = "Ainda não há agente que responda a você.";
  const PAUSED = "Os agentes estão pausados agora.";
  const lead = async (): Promise<unknown[]> =>
    (await shown())
      .filter(
        ({ props }) =>
          (props as { accessibilityLiveRegion?: string })
            .accessibilityLiveRegion === "polite"
      )
      .map(({ props }) => [props.children].flat().at(-1));

  beforeEach(() => {
    phone.store.firstSetup = null;
    phone.store.lacksFirstAgent = false;
    phone.store.arrival = { agentIds: ["a"], byId: null };
    phone.store.agents = [
      Agent.decode({ handle: "lia", id: "a", name: "Lia" }),
    ];
    phone.store.agentsOff = null;
  });

  test("is paused while the pause lasts, and the step stays open", async () => {
    await tap(FOUND);
    await tap(DEAL);
    await expect(lead()).resolves.toStrictEqual([MEET]);
    phone.store.agentsOff = "paused";
    await expect(lead()).resolves.toStrictEqual([PAUSED]);
    phone.store.agentsOff = null;
    await expect(lead()).resolves.toStrictEqual([MEET]);
  });

  test("is no one while there is no AI service, and comes back with it", async () => {
    const met = async (): Promise<unknown[]> =>
      (await shown())
        .filter(({ type }) => type === "AgentFace")
        .map(({ props }) => (props as { agent?: Agent }).agent?.id);
    await tap(FOUND);
    await tap(DEAL);
    await expect(met()).resolves.toStrictEqual(["a"]);
    phone.store.agentsOff = "service";
    await expect(lead()).resolves.toStrictEqual([NONE]);
    await expect(met()).resolves.toStrictEqual([]);
    phone.store.agentsOff = null;
    await expect(lead()).resolves.toStrictEqual([MEET]);
    await expect(met()).resolves.toStrictEqual(["a"]);
  });

  test("has no one to pause when no agent answers them", async () => {
    phone.store.agentsOff = "paused";
    phone.store.arrival = { agentIds: [], byId: null };
    await tap(FOUND);
    await tap(DEAL);
    await expect(lead()).resolves.toStrictEqual([NONE]);
  });
});
