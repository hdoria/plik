// Changing the language of a page that has the texts of one
// (src/renderer/src/languages.ts): the picker, the store and the server's
// settings, with a network that loses files or brings them out of order.
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { catalogs } from "../src/shared/lang";
import { languagesBlock, textsFile } from "../src/shared/page-languages";
import type { CoreEvent } from "../src/shared/rpc";
import type { Settings } from "../src/shared/types";

const all = catalogs();
const textsOf = (code: string) => ({
  code,
  texts: { ...all.en, ...all[code] },
});
const LIST = {
  en: { open: "", texts: "./assets/en-1.js" },
  pt: { open: "", texts: "./assets/pt-1.js" },
  tr: { open: "", texts: "./assets/tr-1.js" },
};
const LATE = "Seu idioma, English, ainda não chegou. Vou continuar tentando.";
const LOST =
  "Não consegui baixar o idioma English. Confira sua conexão e tente de novo.";
const SNAPSHOT = {
  agents: [],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [],
  memories: [],
  messages: [],
  people: [{ about: "", id: "a", name: "Ana", role: "owner" }],
  postgres: { methods: ["setMyLanguage"] },
  routines: [],
  skills: [],
  you: "a",
};

const ignore = (): void => {
  // Nothing to do here.
};
// What the network does with the file of a language, and which were asked for.
let network: (code: string) => Promise<Response>;
const asked: string[] = [];
const comes = async (code: string): Promise<Response> => {
  await Promise.resolve();
  return new Response(textsFile(textsOf(code)));
};
const fails = async (): Promise<Response> => {
  await Promise.resolve();
  throw new TypeError("Failed to fetch");
};
// An answer that comes when the test says.
const held = () => {
  const hold: { answer: (file: Response) => void } = { answer: ignore };
  const promise = new Promise<Response>((resolve) => {
    hold.answer = resolve;
  });
  return { hold, promise };
};
const save = vi.fn<(method: string, params: unknown) => Promise<void>>();

// Everything under way has come, and nothing that waits for a time.
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

// A page of its own for each test, which came in Portuguese: what one brought,
// the next doesn't have.
const openPage = async (language = "pt") => {
  vi.resetModules();
  const { document, window } = parseHTML(
    `<html><body>${languagesBlock(LIST)}<div id="root"></div></body></html>`
  );
  Object.assign(window, { tucano: { onNavigate: () => 0, viewing: () => 0 } });
  Object.assign(globalThis, {
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    Node: window.Node,
    __POPOS_TEXTS__: textsOf("pt"),
    document,
    localStorage: {
      getItem: () => null,
      removeItem: () => 0,
      setItem: () => 0,
    },
    matchMedia: () => ({
      addEventListener: () => 0,
      matches: false,
      removeEventListener: () => 0,
    }),
    window,
  });
  let emit: (e: CoreEvent) => void = ignore;
  const said: { settings?: Settings } = {};
  // oxlint-disable-next-line vitest/prefer-import-in-mock -- its types would ask for every answer
  vi.doMock("../src/renderer/src/rpc", () => ({
    call: async (method: string, params: unknown) => {
      if (method === "snapshot") {
        return { ...SNAPSHOT, settings: said.settings };
      }
      await save(method, params);
      return null;
    },
    connect: async (apply: typeof emit) => {
      await Promise.resolve();
      emit = apply;
    },
    disconnect: () => 0,
  }));
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const store = await import("../src/renderer/src/store");
  const { L, lang } = await import("../src/shared/lang");
  const { LanguagePicker } =
    await import("../src/renderer/src/components/Pages");
  const { settings } = store.getState();
  const born = [lang(), settings.language];
  said.settings = { ...settings, language };
  const root = createRoot(document.querySelector("#root") ?? document.body);
  await act(async () => {
    root.render(
      createElement(LanguagePicker, { onChange: store.setMyLanguage })
    );
    await store.start();
  });
  const change = async (what: () => void): Promise<void> => {
    await act(async () => {
      what();
      await settle();
    });
  };
  return {
    born,
    later: async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    },
    // The language that the page speaks, and the one the picker shows.
    now: () => ({
      picked: document
        .querySelector('[role=radio][aria-checked="true"]')
        ?.getAttribute("lang"),
      save: L("ui.pages.save"),
    }),
    pick: async (code: string): Promise<void> => {
      await change(() => {
        document
          .querySelector<HTMLButtonElement>(`[role=radio][lang="${code}"]`)
          ?.click();
      });
    },
    says: async (code: string): Promise<void> => {
      await change(() => {
        emit({ settings: { ...settings, language: code }, type: "settings" });
      });
    },
    toasts: () => store.getState().toasts.map(({ text }) => text),
  };
};

const SAVE = { en: "Save", pt: "Salvar", tr: "Kaydet" };

beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  save.mockReset().mockResolvedValue();
  network = comes;
  vi.stubGlobal("fetch", async (file: string) => {
    const code = /(?<code>[a-z]+)-1\.js$/u.exec(file)?.groups?.code ?? "";
    asked.push(code);
    return await network(code);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, "__POPOS_TEXTS__");
});

describe("a page that came with one language", () => {
  it("is born in it and asks for no other", async () => {
    const page = await openPage();
    expect(page.born).toStrictEqual(["pt", "pt"]);
    expect(page.now()).toStrictEqual({ picked: "pt", save: SAVE.pt });
    expect(asked).toStrictEqual([]);
  });

  it("brings the one picked, saves it, and changes when the server says so", async () => {
    const page = await openPage();
    await page.pick("en");
    expect(asked).toStrictEqual(["en"]);
    expect(save).toHaveBeenCalledExactlyOnceWith("setMyLanguage", {
      language: "en",
    });
    expect(page.now().save).toBe(SAVE.pt);
    await page.says("en");
    expect(page.now()).toStrictEqual({ picked: "en", save: SAVE.en });
    // Going back asks for nothing.
    await page.says("pt");
    expect(page.now()).toStrictEqual({ picked: "pt", save: SAVE.pt });
    expect(asked).toStrictEqual(["en"]);
  });

  it.each([
    ["the network loses it", fails],
    [
      "it is gone, as after another version of the server",
      async () => {
        await Promise.resolve();
        return new Response("not found", { status: 404 });
      },
    ],
    [
      "another page comes in its place",
      async () => {
        await Promise.resolve();
        return new Response("<!doctype html><title>Wi-Fi</title>");
      },
    ],
  ])("stays, saves nothing and says so when %s", async (_what, answer) => {
    const page = await openPage();
    network = answer;
    await page.pick("en");
    expect(save).not.toHaveBeenCalled();
    expect(page.now()).toStrictEqual({ picked: "pt", save: SAVE.pt });
    expect(page.toasts()).toStrictEqual([LOST]);
    // And trying again works.
    network = comes;
    await page.pick("en");
    expect(save).toHaveBeenCalledOnce();
  });

  it("goes by the last of two picked in a row, whichever comes first", async () => {
    const page = await openPage();
    const { hold, promise } = held();
    network = async (code) => await (code === "en" ? promise : comes(code));
    await page.pick("en");
    // It shows where it is going, and can still go somewhere else.
    expect(page.now()).toStrictEqual({ picked: "en", save: SAVE.pt });
    await page.pick("tr");
    hold.answer(await comes("en"));
    await page.later(0);
    expect(save).toHaveBeenCalledExactlyOnceWith("setMyLanguage", {
      language: "tr",
    });
  });

  it("goes back to its own while another is on its way", async () => {
    const page = await openPage();
    const { hold, promise } = held();
    network = async () => await promise;
    await page.pick("en");
    await page.pick("pt");
    hold.answer(await comes("en"));
    await page.later(0);
    expect(save).toHaveBeenCalledExactlyOnceWith("setMyLanguage", {
      language: "pt",
    });
    expect(page.now()).toStrictEqual({ picked: "pt", save: SAVE.pt });
  });
});

// A part of the app may be read before the texts are kept
// (src/renderer/src/languages.ts), and what it said then would stay an id.
describe("the app, as it is read", () => {
  it("says nothing before it draws", async () => {
    const said: string[] = [];
    vi.doMock(import("../src/shared/lang"), async (original) => {
      const real = await original();
      return {
        ...real,
        L: (id, values) => {
          said.push(id);
          return real.L(id, values);
        },
      };
    });
    try {
      const page = await openPage();
      const drawn = said.length;
      expect(page.now().save).toBe(SAVE.pt);
      expect(said.length).toBeGreaterThan(drawn);
      vi.resetModules();
      said.length = 0;
      await import("../src/renderer/src/App");
      expect(said).toStrictEqual([]);
    } finally {
      vi.doUnmock("../src/shared/lang");
    }
  });
});

describe("a language chosen on another device", () => {
  it("shows once its texts are here, and never without them", async () => {
    const page = await openPage();
    const { hold, promise } = held();
    network = async () => await promise;
    await page.says("en");
    expect(page.now()).toStrictEqual({ picked: "pt", save: SAVE.pt });
    hold.answer(await comes("en"));
    await page.later(0);
    expect(page.now()).toStrictEqual({ picked: "en", save: SAVE.en });
    expect(page.toasts()).toStrictEqual([]);
  });

  it("is asked for again until it comes, and the page says so once", async () => {
    const page = await openPage();
    network = fails;
    await page.says("en");
    expect(page.toasts()).toStrictEqual([LATE]);
    await page.later(2000);
    await page.later(4000);
    // The notice left by itself, and didn't come back.
    expect(page.toasts()).toStrictEqual([]);
    expect(asked).toStrictEqual(["en", "en", "en"]);
    network = comes;
    await page.later(8000);
    expect(page.now()).toStrictEqual({ picked: "en", save: SAVE.en });
  });

  it("is let go when the server says one that the page has", async () => {
    const page = await openPage();
    network = fails;
    await page.says("en");
    await page.says("pt");
    network = comes;
    await page.later(120_000);
    expect(asked).toStrictEqual(["en"]);
    expect(page.now()).toStrictEqual({ picked: "pt", save: SAVE.pt });
  });

  it("opens the page in the one it has when it came just before", async () => {
    network = fails;
    const page = await openPage("en");
    expect(page.now()).toStrictEqual({ picked: "pt", save: SAVE.pt });
    network = comes;
    await page.later(2000);
    expect(page.now()).toStrictEqual({ picked: "en", save: SAVE.en });
  });
});
