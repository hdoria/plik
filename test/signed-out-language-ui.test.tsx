// The language of the page that the app is in: the one the server gave it in,
// until the first state comes, and then the one that says. It is what the page
// says in once the device is signed out (ACCESS_SHIM in src/server/web-shim.ts),
// and nothing of the app is left over that. The bridge around it, and what is
// said before the app is read, are test/first-state.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";

import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pageIn } from "../src/server/page-language";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { ACCESS_SHIM } from "../src/server/web-shim";
import { catalogs } from "../src/shared/lang";
import { languagesBlock, textsFile } from "../src/shared/page-languages";
import { Gate } from "./helpers/gate";

const noop = (): void => {
  // Nothing to do here.
};
const HTML = readFileSync(
  path.join(import.meta.dirname, "../src/renderer/index.html"),
  "utf-8"
);
const all = catalogs();
const textsOf = (code: string) => ({
  code,
  texts: { ...all.en, ...all[code] },
});
const LIST = languagesBlock({
  en: { open: "", texts: "./assets/en-1.js" },
  pt: { open: "", texts: "./assets/pt-1.js" },
  tr: { open: "", texts: "./assets/tr-1.js" },
});
const SAID = {
  en: "This device has been signed out of",
  pt: "Este aparelho foi desconectado de",
  tr: "oturumu kapatıldı",
};
type Code = keyof typeof SAID;
// How long the app waits before it shows its opening screen.
const OPENING_MS = 600;
const LOADING = {
  en: "Loading",
  pt: "Carregando",
  tr: "yükleniyor",
};

// The faces need a canvas.
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({ destroy: noop, update: noop }),
}));

const stateIn = (language: Code) =>
  postgresSnapshot(
    {
      agents: [],
      boardReplies: [],
      conversations: [
        { id: "general", kind: "channel", members: [], name: "general" },
      ],
      former: [],
      managesAgents: true,
      messages: [],
      pendingDms: [],
      people: [{ about: "", id: "me", name: "Ana Prado", role: "owner" }],
      you: "me",
    },
    {
      agents: { manage: true, service: "unavailable" },
      installation: "Team",
      methods: ["setMyLanguage"],
      name: "Ana Prado",
      prefs: { language },
    }
  );

// The page as the server gives it in `given`, in a browser that speaks another
// language, with the whole app in it and its state still on its way. Each is a
// new app, which has the texts of that language alone.
const open = async (given: Code, theirs: Code) => {
  vi.resetModules();
  const {
    document,
    Event: PageEvent,
    window,
  } = parseHTML(pageIn(HTML, given).replace("</body>", `${LIST}</body>`));
  Object.defineProperty(document, "activeElement", { get: () => null });
  Object.assign(document, { oninput: null });
  Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
  // What a window here is given stays with the next one too.
  Reflect.deleteProperty(window, "__TUCANO_SIGNED_OUT__");
  const storage = { getItem: () => null, removeItem: noop, setItem: noop };
  Object.assign(globalThis, {
    Event: PageEvent,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    Node: window.Node,
    ResizeObserver: class {
      disconnect = noop;
      observe = noop;
    },
    __POPOS_TEXTS__: textsOf(given),
    document,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    localStorage: storage,
    matchMedia: () => ({
      addEventListener: noop,
      matches: false,
      removeEventListener: noop,
    }),
    sessionStorage: storage,
    window,
  });
  vi.stubGlobal("navigator", {
    language: given === "pt" ? "en-US" : "pt-BR",
    userAgent: "",
  });
  const state = new Gate();
  // oxlint-disable-next-line vitest/prefer-import-in-mock -- its types would ask for every answer
  vi.doMock("../src/renderer/src/rpc", () => ({
    call: async (method: string) => {
      if (method !== "snapshot") {
        throw new Error(`Nothing answers ${method}`);
      }
      await state.passed();
      return stateIn(theirs);
    },
    connect: async () => {
      await Promise.resolve();
    },
    disconnect: noop,
  }));
  // The app's own React, read again with it.
  const { act } = await import("react");
  const doing = async (
    what: () => Promise<void> | void,
    ms = 0
  ): Promise<void> => {
    await act(async () => {
      await what();
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  await doing(async () => {
    await import("../src/renderer/src/main");
  });
  await doing(noop, OPENING_MS);
  return {
    document,
    // The server refuses this device from now on.
    refused: async (): Promise<string> => {
      await doing(() => {
        // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- runs the page's own script, as the browser does
        new Function(`${ACCESS_SHIM}; access.answer(401)`)();
      });
      return document.body.textContent;
    },
    stateComes: async (): Promise<void> => {
      await doing(() => {
        state.open();
      });
      // Their texts come after it, when the page doesn't have them.
      await doing(noop);
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (file: string) => {
    await Promise.resolve();
    const code = /(?<code>en|pt|tr)-1\.js$/u.exec(file)?.groups?.code;
    return code === undefined
      ? new Response("not found", { status: 404 })
      : new Response(textsFile(textsOf(code)));
  });
});

afterEach(() => {
  vi.doUnmock("../src/renderer/src/rpc");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, "__POPOS_TEXTS__");
});

// Reading the whole app takes a while on a busy machine.
describe("the page of a device that is signed out", { timeout: 30_000 }, () => {
  it.each(["en", "pt", "tr"] as const)(
    "given in %s, says it in that language with the app there and no state yet",
    async (given) => {
      const page = await open(given, given);
      expect(page.document.body.textContent).toContain(LOADING[given]);
      await expect(page.refused()).resolves.toContain(SAID[given]);
      expect(page.document.querySelector("#root")).toBeNull();
    }
  );

  // The server couldn't read theirs, and gave the page in the installation's.
  it.each([
    ["pt", "en"],
    ["en", "tr"],
    ["tr", "pt"],
  ] as const)(
    "given in %s to someone whose language is %s, says it in theirs once the state came",
    async (given, theirs) => {
      const page = await open(given, theirs);
      await page.stateComes();
      expect(page.document.querySelector(".app")?.textContent).toContain(
        "general"
      );
      const said = await page.refused();
      expect(said).toContain(SAID[theirs]);
      expect(said).not.toContain("general");
      expect(page.document.querySelector("#root")).toBeNull();
    }
  );
});
