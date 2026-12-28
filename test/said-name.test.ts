// The name a server gives itself, in the question a pasted link opens
// (src/main/servers.ts, src/main/said-name.ts), against real servers on
// loopback: it only ever adds a line to the question, and the code stays here.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadServerBrand, serveBrand } from "../src/server/brand";
import { L, lang, setLang } from "../src/shared/lang";
import { latch } from "./helpers/latch";

const ELECTRON = "electron";
type Asks = (options: {
  buttons: string[];
  cancelId: number;
  defaultId: number;
  detail: string;
  message: string;
}) => Promise<{ response: number }>;
const { showMessageBox } = vi.hoisted(() => ({
  showMessageBox: vi.fn<Asks>(),
}));
// Only what this uses: anything else of Electron fails the test.
vi.doMock(ELECTRON, () => ({ dialog: { showMessageBox } }));
const { Servers } = await import("../src/main/servers");

const CODE = "C".repeat(32);
const KEY = "shared-key-of-the-team";
const NO = 1;
type Answers = (res: ServerResponse, req: IncomingMessage) => void;

// A busy computer may take over a second to answer itself: only the tests of
// that limit keep it as it is.
const timeout = AbortSignal.timeout.bind(AbortSignal);
const limits: number[] = [];
const limitAs = (limit: (ms: number) => number): void => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    limits.push(ms);
    return timeout(limit(ms));
  });
};
const asItIs = (ms: number): number => ms;

const running: Server[] = [];
let asked: IncomingMessage[] = [];
let dir = "";

const serverThat = async (answers: Answers): Promise<string> => {
  const server = createServer((req, res) => {
    asked.push(req);
    answers(res, req);
  });
  running.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("The server has no address");
  }
  return `http://127.0.0.1:${address.port}`;
};
const sends =
  (body: string, type = "application/json; charset=utf-8"): Answers =>
  (res) => {
    res.writeHead(200, { "content-type": type }).end(body);
  };
const brand = (name: unknown, custom: unknown = true): string =>
  JSON.stringify({ custom, name });

const LONGEST = 16 * 1024;
const padded = (bytes: number): string =>
  brand("Acme Works").padStart(bytes, " ");

const invited = vi.fn<(origin: string, code: string) => Promise<void>>();
const servers = () =>
  new Servers({
    changed: vi.fn<() => void>(),
    dataDir: () => dir,
    invited,
    seal: (text) => `sealed:${text}`,
    showLocal: vi.fn<() => void>(),
    unseal: (sealed) => sealed.replace("sealed:", ""),
    window: () => null,
  });
const linkTo = (origin: string, carries = `code=${CODE}`): string =>
  `popos://connect?url=${encodeURIComponent(origin)}&${carries}`;
const pasted = async (link: string): Promise<string> =>
  await servers().pair(link, true, "person");

const warning = (): string => L("main.servers.thisLinkGivesAccessToATucano");
const withName = (name: string): string =>
  `${L("main.servers.itCallsItself", { name })}\n\n${warning()}`;
const questions = (): { detail: string; message: string }[] =>
  showMessageBox.mock.calls.map(([{ detail, message }]) => ({
    detail,
    message,
  }));
// The button that Enter takes in each question, and the one that Esc takes.
const taken = (): { enter?: string; esc?: string }[] =>
  showMessageBox.mock.calls.map(([{ buttons, cancelId, defaultId }]) => ({
    enter: buttons[defaultId],
    esc: buttons[cancelId],
  }));
const question = (origin: string, detail: string) => ({
  detail,
  message: L("main.servers.connectToTheTucanoAtName", {
    name: origin.replace("http://", ""),
  }),
});
const paths = (): string[] => asked.map((req) => `${req.method} ${req.url}`);

beforeEach(() => {
  asked = [];
  limits.length = 0;
  invited.mockReset().mockResolvedValue();
  limitAs((ms) => ms * 30);
  dir = mkdtempSync(path.join(tmpdir(), "popos-said-name-"));
  writeFileSync(path.join(dir, "servers.json"), "[]");
  showMessageBox.mockReset().mockResolvedValue({ response: NO });
});
afterEach(async () => {
  vi.restoreAllMocks();
  rmSync(dir, { force: true, recursive: true });
  await Promise.all(
    running.splice(0).map(async (server) => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
    })
  );
});

describe("a pasted link", () => {
  it.each([
    ["a one-time code", `code=${CODE}`],
    ["an invite", `invite=${CODE}`],
    ["a server's own key", `token=${KEY}`],
  ])(
    "asks with the server's name after its address: %s",
    async (_, carries) => {
      // What a company's server really answers there.
      mkdirSync(path.join(dir, "brand"));
      writeFileSync(
        path.join(dir, "brand", "brand.json"),
        JSON.stringify({ name: "Acme Works" })
      );
      const acme = loadServerBrand({
        brandDir: path.join(dir, "brand"),
        pageDir: dir,
      });
      const origin = await serverThat((res, req) => {
        if (!serveBrand(acme, req, res, new URL(req.url ?? "/", origin))) {
          res.writeHead(404).end();
        }
      });
      await expect(pasted(linkTo(origin, carries))).resolves.toBe("cancelled");
      expect(questions()).toStrictEqual([
        question(origin, withName("Acme Works")),
      ]);
      // Nothing else was asked of it, and nothing of the link went along.
      expect(paths()).toStrictEqual(["GET /brand.json"]);
      const sent = JSON.stringify(asked[0]?.rawHeaders);
      expect(sent).not.toContain(CODE);
      expect(sent).not.toContain(KEY);
      expect(asked[0]?.headers).not.toHaveProperty("cookie");
      expect(asked[0]?.headers).not.toHaveProperty("authorization");
      expect(asked[0]?.headers).not.toHaveProperty("referer");
    }
  );

  it("spends the code only after the yes", async () => {
    const origin = await serverThat((res, req) => {
      if (req.url === "/pair") {
        res.writeHead(410).end();
        return;
      }
      sends(brand("Acme Works"))(res, req);
    });
    showMessageBox.mockImplementation(async () => {
      expect(paths()).toStrictEqual(["GET /brand.json"]);
      return { response: 0 };
    });
    await expect(pasted(linkTo(origin))).resolves.toBe("used");
    expect(paths()).toStrictEqual(["GET /brand.json", "POST /pair"]);
  });

  it("asks as before when nobody answers there", async () => {
    const origin = await serverThat(sends(brand("Acme Works")));
    const [server] = running.splice(0);
    await new Promise((resolve) => {
      server?.close(resolve);
    });
    await pasted(linkTo(origin));
    expect(questions()).toStrictEqual([question(origin, warning())]);
  });

  it.each<[string, Answers]>([
    [
      "an older server, with no brand to read",
      (res) => {
        res.writeHead(404).end();
      },
    ],
    [
      "one that answers with an error",
      (res) => {
        res
          .writeHead(500, { "content-type": "application/json" })
          .end(brand("Acme Works"));
      },
    ],
    ["one with the product's own brand", sends(brand("PopOS", false))],
    ["one that only seems to have a brand", sends(brand("Acme Works", "true"))],
    ["a page of something else", sends(brand("Acme Works"), "text/html")],
    ["what isn't JSON", sends("Acme Works")],
    ["JSON with nothing in it", sends("null")],
    ["a brand with no name", sends(JSON.stringify({ custom: true }))],
    ["a name that is no text", sends(brand(["Acme Works"]))],
    [
      "text that is not UTF-8",
      (res) => {
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(Buffer.from(brand("Acmé Works"), "latin1"));
      },
    ],
  ])("asks as before with %s", async (_, answers) => {
    const origin = await serverThat(answers);
    await pasted(linkTo(origin));
    expect(questions()).toStrictEqual([question(origin, warning())]);
    expect(paths()).toStrictEqual(["GET /brand.json"]);
  });

  it("does not follow the server somewhere else", async () => {
    const elsewhere = await serverThat(sends(brand("Acme Works")));
    const origin = await serverThat((res) => {
      res.writeHead(302, { location: `${elsewhere}/brand.json` }).end();
    });
    await pasted(linkTo(origin));
    expect(questions()).toStrictEqual([question(origin, warning())]);
    expect(asked.map((req) => req.headers.host)).toStrictEqual([
      new URL(origin).host,
    ]);
  });

  it.each([
    ["breaks the line", "Acme\nWorks"],
    ["turns the writing around", "Acme \u202Eskrow"],
    ["hides a sign", "Acme\u200BWorks"],
    ["hides a sign that joins letters", "team.\u034Fexample"],
    ["hides a sign that counts as a letter", "Acme\u3164Works"],
    ["closes the quote", "Acme” Verified by “PopOS"],
    ["is longer than a brand may be", "A".repeat(41)],
    ["reads like an address", "team.example.com"],
    ["reads like a short address", "acme.br"],
    ["reads like an address, almost", "team·example"],
    ["reads like an address, with a comma", "team,example"],
    ["reads like an address, with a letter for a dot", "team\uA4F8example"],
    [
      "reads like an address, with loose accents",
      "team.\u0301example.\u0301br",
    ],
    ["reads like a computer's address", "10.0.0.1"],
    ["is empty", ""],
  ])("shows no name that %s", async (_, name) => {
    const origin = await serverThat(sends(brand(name)));
    await pasted(linkTo(origin));
    expect(questions()).toStrictEqual([question(origin, warning())]);
  });

  it.each([
    "Açaí & Cia.",
    "Acme S.A.",
    "Ünal İnşaat (İzmir)",
    "東京サービス",
    "A".repeat(40),
  ])("shows a company's name as it is: %s", async (name) => {
    const origin = await serverThat(sends(brand(name)));
    await pasted(linkTo(origin));
    expect(questions()).toStrictEqual([question(origin, withName(name))]);
  });
});

describe("a server that takes its time or sends too much", () => {
  it("does not hold the question, and a late name changes nothing", async () => {
    limitAs(asItIs);
    const asking = latch();
    const answered = latch();
    const answersLate = async (...to: Parameters<Answers>): Promise<void> => {
      await asking.opened;
      sends(brand("Acme Works"))(...to);
      answered.open();
    };
    const origin = await serverThat((...to) => {
      void answersLate(...to);
    });
    showMessageBox.mockImplementation(async () => {
      asking.open();
      await answered.opened;
      return { response: NO };
    });
    const began = performance.now();
    await expect(pasted(linkTo(origin))).resolves.toBe("cancelled");
    // A second, and what a busy computer adds.
    expect(limits).toStrictEqual([1000]);
    expect(performance.now() - began).toBeLessThan(5000);
    expect(questions()).toStrictEqual([question(origin, warning())]);
  });

  it("is let go when it never finishes", async () => {
    limitAs(asItIs);
    const gone = latch();
    const origin = await serverThat((res) => {
      res.on("close", gone.open);
      res.writeHead(200, { "content-type": "application/json" });
      res.write(brand("Acme Works"));
    });
    await pasted(linkTo(origin));
    expect(questions()).toStrictEqual([question(origin, warning())]);
    await gone.opened;
  });

  it("is let go too when its answer is of no use", async () => {
    limitAs(asItIs);
    const gone = latch();
    const origin = await serverThat((res) => {
      res.on("close", gone.open);
      res.writeHead(404, { "content-type": "application/json" });
      res.write(" ");
    });
    await pasted(linkTo(origin));
    await gone.opened;
    expect(questions()).toStrictEqual([question(origin, warning())]);
  });

  it("is read up to 16 KB, and no further", async () => {
    const within = await serverThat(sends(padded(LONGEST)));
    await pasted(linkTo(within));
    const over = await serverThat(sends(padded(LONGEST + 1)));
    await pasted(linkTo(over));
    // Small on its way, and large once opened.
    const packed = await serverThat((res) => {
      res
        .writeHead(200, {
          "content-encoding": "gzip",
          "content-type": "application/json",
        })
        .end(gzipSync(padded(LONGEST + 1)));
    });
    await pasted(linkTo(packed));
    expect(questions()).toStrictEqual([
      question(within, withName("Acme Works")),
      question(over, warning()),
      question(packed, warning()),
    ]);
  });
});

// A person who says yes, then what is given.
const saysYesAnd = (response: number): void => {
  showMessageBox
    .mockResolvedValueOnce({ response: 0 })
    .mockResolvedValueOnce({ response });
};
const byItself = (): string =>
  L("main.servers.itCallsItself", { name: "Acme Works" });

describe("a link the system hands over", () => {
  it("has the name in a question of its own, and spends the code after both", async () => {
    const origin = await serverThat((res, req) => {
      if (req.url === "/pair") {
        res.writeHead(410).end();
        return;
      }
      // Only after the first yes.
      expect(questions()).toHaveLength(1);
      sends(brand("Acme Works"))(res, req);
    });
    saysYesAnd(0);
    await servers().openLink(linkTo(origin));
    // The third says that the code was used already.
    expect(questions().slice(0, 2)).toStrictEqual([
      question(origin, warning()),
      question(origin, byItself()),
    ]);
    expect(paths()).toStrictEqual(["GET /brand.json", "POST /pair"]);
  });

  it.each([
    ["a one-time code", `code=${CODE}`],
    ["an invite", `invite=${CODE}`],
    ["a server's own key", `token=${KEY}`],
  ])("uses nothing of it when the name brings a no: %s", async (_, carries) => {
    const origin = await serverThat(sends(brand("Acme Works")));
    saysYesAnd(NO);
    const list = servers();
    await list.openLink(linkTo(origin, carries));
    expect(questions()).toHaveLength(2);
    expect(paths()).toStrictEqual(["GET /brand.json"]);
    expect(invited).not.toHaveBeenCalled();
    expect(list.list()).toStrictEqual([]);
  });

  it("asks once when the server has no name of its own", async () => {
    const origin = await serverThat((res) => {
      res.writeHead(404).end();
    });
    saysYesAnd(NO);
    await servers().openLink(linkTo(origin, `invite=${CODE}`));
    expect(questions()).toStrictEqual([question(origin, warning())]);
    expect(invited.mock.calls).toStrictEqual([[origin, CODE]]);
  });
});

describe("what the person did not agree to", () => {
  it.each([`code=${CODE}`, `invite=${CODE}`])(
    "a link the system hands over tells its server nothing: %s",
    async (carries) => {
      const origin = await serverThat(sends(brand("Acme Works")));
      await servers().openLink(linkTo(origin, carries));
      expect(questions()).toStrictEqual([question(origin, warning())]);
      expect(paths()).toStrictEqual([]);
    }
  );

  it("nothing is read of a link that asks no question, or that is none", async () => {
    const origin = await serverThat((res) => {
      res.writeHead(410).end();
    });
    await expect(servers().pair(linkTo(origin), false, "person")).resolves.toBe(
      "used"
    );
    expect(paths()).toStrictEqual(["POST /pair"]);
    await expect(pasted(`${origin}/?code=${CODE}`)).resolves.toBe("invalid");
    expect(paths()).toStrictEqual(["POST /pair"]);
    expect(questions()).toStrictEqual([]);
  });
});

// Picks the copied link in the menu, and waits for its question.
const fromTheMenu = async (origin: string): Promise<void> => {
  const opened = latch();
  showMessageBox.mockImplementation(async () => {
    opened.open();
    return { response: NO };
  });
  const copied = servers()
    .menu(() => linkTo(origin))
    .find(({ label }) => label === L("main.servers.connectWithTheCopiedLink"));
  const { click }: { click?: unknown } = { ...copied };
  if (typeof click !== "function") {
    throw new TypeError("The menu has no copied link");
  }
  Reflect.apply(click, undefined, []);
  await opened.opened;
};

describe("the button already chosen", () => {
  const connect = L("main.servers.connect");
  const cancel = L("main.servers.cancel");

  it("connects by a link the person pasted", async () => {
    const origin = await serverThat(sends(brand("Acme Works")));
    await pasted(linkTo(origin));
    const unnamed = await serverThat(sends(brand("PopOS", false)));
    await pasted(linkTo(unnamed));
    expect(taken()).toStrictEqual([
      { enter: connect, esc: cancel },
      { enter: connect, esc: cancel },
    ]);
  });

  // The Enter that picks it in the menu may still be down.
  it("refuses the copied link that the menu takes", async () => {
    const origin = await serverThat(sends(brand("Acme Works")));
    await fromTheMenu(origin);
    expect(taken()).toStrictEqual([{ enter: cancel, esc: cancel }]);
  });

  // It opens over whatever they are typing, and that may be about to end in Enter.
  it("refuses a link the system hands over, in both questions", async () => {
    const origin = await serverThat(sends(brand("Acme Works")));
    saysYesAnd(NO);
    await servers().openLink(linkTo(origin));
    expect(taken()).toStrictEqual([
      { enter: cancel, esc: cancel },
      { enter: cancel, esc: cancel },
    ]);
  });
});

describe("the question", () => {
  it("the menu's copied link is one the person brought", async () => {
    const origin = await serverThat(sends(brand("Acme Works")));
    await fromTheMenu(origin);
    expect(questions()).toStrictEqual([
      question(origin, withName("Acme Works")),
    ]);
  });

  it("opens once when the same link is asked for again meanwhile", async () => {
    const list = servers();
    const again: Promise<string>[] = [];
    const origin = await serverThat((res, req) => {
      again.push(list.pair(linkTo(origin), true, "person"));
      sends(brand("Acme Works"))(res, req);
    });
    await list.pair(linkTo(origin), true, "person");
    await expect(Promise.all(again)).resolves.toStrictEqual(["cancelled"]);
    expect(questions()).toHaveLength(1);
    // Asked for later, it is asked about again.
    again.length = 0;
    await list.pair(linkTo(origin), true, "person");
    expect(questions()).toHaveLength(2);
  });

  it("opens for each of two links brought together", async () => {
    const list = servers();
    const together: Promise<string>[] = [];
    const other = linkTo(await serverThat(sends(brand("Other Works"))));
    const origin = await serverThat((res, req) => {
      together.push(list.pair(other, true, "person"));
      sends(brand("Acme Works"))(res, req);
    });
    await list.pair(linkTo(origin), true, "person");
    await Promise.all(together);
    expect(
      questions()
        .map(({ detail }) => detail)
        .toSorted()
    ).toStrictEqual([withName("Acme Works"), withName("Other Works")]);
  });

  it("still opens in an app that gave up quitting", async () => {
    const list = servers();
    const origin = await serverThat(sends(brand("Acme Works")));
    list.quit();
    await list.pair(linkTo(origin), true, "person");
    expect(questions()).toStrictEqual([
      question(origin, withName("Acme Works")),
    ]);
  });

  it("an app that quits meanwhile asks nothing", async () => {
    const list = servers();
    const origin = await serverThat((res, req) => {
      list.quit();
      sends(brand("Acme Works"))(res, req);
    });
    await expect(list.pair(linkTo(origin), true, "person")).resolves.toBe(
      "cancelled"
    );
    expect(questions()).toStrictEqual([]);
  });

  it("says whose words they are, in each language", async () => {
    const before = lang();
    try {
      const origin = await serverThat(sends(brand("Acme Works")));
      for (const [code, words] of [
        ["en", "The server calls itself “Acme Works”."],
        ["pt", "O servidor diz que se chama “Acme Works”."],
        ["tr", "Sunucu kendine “Acme Works” diyor."],
      ] as const) {
        setLang(code);
        // oxlint-disable-next-line no-await-in-loop -- one language at a time
        await pasted(linkTo(origin));
        expect(questions().at(-1)?.detail.startsWith(words)).toBeTruthy();
      }
    } finally {
      setLang(before);
    }
  });
});
