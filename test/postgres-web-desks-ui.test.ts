// An agent's desktop in the app's real page on the built server (out/), on
// PostgreSQL, in Chromium: the owner opens it, an administrator watches, one has
// it at a time with the mouse and the keyboard, what isn't confirmed stops the
// rest, and whoever is no administrator any more sees nothing. The link is the
// real one, and so is the program that answers for the box, whose screen is a
// drawing (helpers/fake-desk.ts). Needs `npm run build`, Chromium (Playwright)
// and Docker: runs only with POSTGRES_PROOF=1. DESKS_SHOTS=<folder> keeps
// pictures of what it saw.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Locator, Page, Route } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { PostgresPeople } from "../src/core/postgres/people";
import { SIZE } from "../src/runner/desk/picture.ts";
import { serve } from "../src/runner/serve.ts";
import { Store } from "../src/runner/store.ts";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { FakeDesk } from "./helpers/fake-desk";
import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { makeAgent } from "./helpers/make-agent";
import { errorsByCase } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";

const LATE = 180_000;
const SHOTS = process.env.DESKS_SHOTS ?? "";
const FIELD = ".composer__field textarea";
const WIDE = { height: 860, width: 1280 };
const PHONE = { height: 780, width: 390 };
const ready = builtServerReady && existsSync(chromium.executablePath());

// What its screen shows, each with a colour of its own, by which a page is asked
// what it shows.
const COLOURS = {
  "Carta para a Horta Azul": [40, 90, 160],
  "Contas de março": [30, 120, 70],
  Nada: [70, 70, 80],
  "Uma senha à mostra": [160, 50, 50],
} as const;
type Shown = keyof typeof COLOURS;

// Without the colours' profile that Chromium puts in it and the box's program
// doesn't: the server passes on only what that one makes.
const plain = (jpeg: Buffer): Buffer => {
  const parts = [jpeg.subarray(0, 2)];
  let at = 2;
  while (jpeg[at + 1] !== 0xda) {
    const end = at + 2 + jpeg.readUInt16BE(at + 2);
    if (jpeg[at + 1] !== 0xe2) {
      parts.push(jpeg.subarray(at, end));
    }
    at = end;
  }
  return Buffer.concat([...parts, jpeg.subarray(at)]);
};

const drawing = async (page: Page, words: string): Promise<Buffer> => {
  const [, colour = COLOURS.Nada] =
    Object.entries(COLOURS).find(([one]) => one === words) ?? [];
  const url = await page.evaluate(
    ({ paint, size, title }) => {
      const canvas = document.createElement("canvas");
      Object.assign(canvas, size);
      const at = canvas.getContext("2d");
      if (at !== null) {
        at.fillStyle = paint;
        at.fillRect(0, 0, size.width, size.height);
        at.fillStyle = "white";
        at.fillRect(140, 90, 1000, 640);
        at.fillStyle = "#222";
        at.font = "36px sans-serif";
        at.fillText(title, 200, 170);
      }
      return canvas.toDataURL("image/jpeg", 0.8);
    },
    { paint: `rgb(${colour.join(",")})`, size: SIZE, title: words }
  );
  return plain(Buffer.from(url.split(",")[1] ?? "", "base64"));
};

const tab = (page: Page): Locator =>
  page.getByRole("tab", { name: "Área de trabalho" });
const desk = (page: Page): Locator => page.locator(".desk-view");
const press = async (page: Page, name: string): Promise<void> => {
  await desk(page).getByRole("button", { exact: true, name }).click();
};
const says = async (page: Page, words: string): Promise<void> => {
  await desk(page).getByRole("status").filter({ hasText: words }).waitFor();
};

// Until its picture is of this.
const sees = async (page: Page, words: Shown): Promise<void> => {
  const near = COLOURS[words];
  await expect
    .poll(
      async () => {
        const dot = await page.evaluate(() => {
          const at = document.querySelector<HTMLCanvasElement>(
            ".desk-screen canvas"
          );
          return [
            ...(at?.getContext("2d")?.getImageData(9, 9, 1, 1).data ?? []),
          ];
        });
        return near.every((one, n) => Math.abs(one - (dot[n] ?? 999)) < 12);
      },
      { message: `the picture of ${words}`, timeout: 20_000 }
    )
    .toBeTruthy();
};

// What comes of a request.
type Fate = (route: Route) => Promise<void>;
const goesOn: Fate = async (route) => {
  await route.continue();
};
const isLost: Fate = async (route) => {
  await route.abort("connectionreset");
};

const shoot = async (page: Page, name: string): Promise<void> => {
  for (const [size, viewport] of Object.entries({ PHONE, WIDE })) {
    // oxlint-disable-next-line no-await-in-loop -- one width, then the other
    await page.setViewportSize(viewport);
    // oxlint-disable-next-line no-await-in-loop -- as above
    const past = await pastTheEdge(page, { parts: ".desk-view *" });
    expect({ name, past, size }).toStrictEqual({ name, past: [], size });
    for (const colorScheme of ["light", "dark"] as const) {
      if (SHOTS !== "") {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await page.waitForTimeout(400);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await page.screenshot({
          path: path.join(SHOTS, `desk-${name}-${size}-${colorScheme}.png`),
        });
      }
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
};

describe.skipIf(!ready)("an agent's desktop, in the browser", () => {
  let server: BuiltServer;
  let browser: Browser;
  let link: Promise<void> | undefined;
  let ana: Page;
  let bruno: Page;
  let caio: Page;
  const stop = new AbortController();
  const box = new FakeDesk("1");
  let disk = "";
  const errors = errorsByCase();
  // What comes of what Ana's page asks her desktop for. All of it passes by here
  // from before the page opens until it closes, and a case only changes this. An
  // interceptor put in place in the middle of a case may miss the very next
  // request, and one taken away with a request on its way may answer it twice.
  const fate = { hands: goesOn, picture: goesOn };
  let isHalfway = false;

  const newPage = async (): Promise<Page> => {
    const context = await browser.newContext({
      colorScheme: "light",
      locale: "pt-BR",
      permissions: ["clipboard-read", "clipboard-write"],
      serviceWorkers: "block",
      viewport: WIDE,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    errors.watch(page);
    return page;
  };
  const shows = (words: Shown): void => {
    box.shows = words;
  };
  // Letters typed there so far, in the words of the hands.
  const typedThere = (): string =>
    box.done
      .filter((one) => one.startsWith("key --delay 4 U"))
      .flatMap((one) => one.split(" ").slice(3))
      .map((one) => String.fromCodePoint(Number.parseInt(one.slice(1), 16)))
      .join("");
  // Whether the pointer went from one place to another there with a button down.
  const wasDragged = (): boolean => {
    let isDown = false;
    let isDrag = false;
    let at = "";
    const said = box.done.join(" ");
    for (const [what] of said.matchAll(
      /mousemove \d+ \d+|mouse(?:down|up)/gu
    )) {
      if (what.startsWith("mousemove")) {
        isDrag ||= isDown && what !== at;
        at = what;
      } else {
        isDown = what === "mousedown";
      }
    }
    return isDrag;
  };
  const isDownThere = (): boolean =>
    box.done
      .flatMap((one) => one.split(" "))
      .findLast((word) => word === "mousedown" || word === "mouseup") ===
    "mousedown";
  const movesThere = (): number =>
    box.done.filter((one) => one.startsWith("mousemove")).length;
  // Over her screen, from one place to another.
  const moves = async (): Promise<void> => {
    const before = movesThere();
    const hands = ana.locator(".desk-screen__hands");
    await hands.hover({ position: { x: 80, y: 80 } });
    await hands.hover({ position: { x: 160, y: 120 } });
    await expect.poll(movesThere).toBeGreaterThan(before);
  };
  const typesThere = async (text: string): Promise<void> => {
    await expect.poll(typedThere, { timeout: 20_000 }).toBe(text);
    box.done.length = 0;
  };

  beforeAll(async () => {
    disk = mkdtempSync(path.join(tmpdir(), "desks-"));
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({});
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch({ headless: true });
    const easel = await browser.newPage();
    const drawn = new Map<string, Promise<Buffer>>();
    box.draws = async (words) => {
      const one = drawn.get(words) ?? drawing(easel, words);
      drawn.set(words, one);
      return await one;
    };

    ana = await newPage();
    await ana.route("**/desk/*/hands", async (route) => {
      await fate.hands(route);
    });
    await ana.route("**/desk/*/picture?*", async (route) => {
      await fate.picture(route);
    });
    await firstNavigation(
      ana,
      /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
    );
    await ana.locator("form button").first().click();
    await ana.locator(FIELD).waitFor();
    await makeAgent(ana, "Lia");

    const people = new PostgresPeople(server.admin);
    const everyone = await people.people();
    const owner = everyone.find((p) => p.role === "owner");
    if (owner === undefined) {
      throw new Error("no owner");
    }
    const comes = async (
      name: string,
      role: "admin" | "member"
    ): Promise<Page> => {
      const invite = await people.createInvite(owner, { role });
      const page = await newPage();
      await firstNavigation(page, `${server.url}/?invite=${invite.code}`);
      await page.locator("#name").fill(name);
      await page.locator('form[action="./join"] button').click();
      await page.locator(FIELD).waitFor();
      return page;
    };
    bruno = await comes("Bruno Lima", "admin");
    caio = await comes("Caio Reis", "member");

    const row = ana.locator(".agent-row", { hasText: "Lia" });
    await row.hover();
    await row.locator(".agent-row__gear").click();
    await ana.getByRole("tab", { name: "Perfil" }).waitFor();
    const { hash } = new URL(ana.url());
    await bruno.goto(`${server.url}/${hash}`);
    await bruno.getByRole("tab", { name: "Perfil" }).waitFor();
  }, 300_000);

  // A case that stopped halfway leaves none of it to the next: no request lost,
  // no button down, no words over the screen. Done here, and not as it stops, so
  // that what its pages showed is still there to be told.
  beforeEach(async () => {
    fate.hands = goesOn;
    fate.picture = goesOn;
    if (isHalfway) {
      isHalfway = false;
      await ana.setViewportSize(WIDE);
      await reloadToPrepare(ana);
      await ana.mouse.up();
      await tab(ana).click();
    }
  }, LATE);

  afterEach(({ task }) => {
    isHalfway = task.result?.state === "fail";
    errors.check();
  });

  afterAll(async () => {
    stop.abort();
    await link;
    await browser?.close();
    await server?.clean();
    rmSync(disk, { force: true, recursive: true });
  }, LATE);

  it(
    "is on the page of whoever may use it, as soon as there is one",
    async () => {
      await expect(tab(ana).count()).resolves.toBe(0);
      const settings = await browser.newContext({
        locale: "pt-BR",
        storageState: await ana.context().storageState(),
        viewport: WIDE,
      });
      const page = await settings.newPage();
      errors.watch(page);
      await firstNavigation(page, `${server.url}/`);
      await page.getByRole("button", { name: "Pessoas e papéis" }).click();
      const card = page.locator(".card").filter({
        has: page.getByRole("heading", { name: "Computador dos agentes" }),
      });
      await card.getByRole("button", { name: "Conectar computador" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Nome aqui").fill("Servidor principal");
      await page.keyboard.press("Enter");
      const lines = await dialog.locator("textarea").inputValue();
      await dialog.getByRole("button", { name: "Concluir" }).click();
      const { address = "", key = "" } =
        /^POPOS_SERVER_URL=(?<address>\S+)\nPOPOS_RUNNER_KEY=(?<key>\S+)$/u.exec(
          lines
        )?.groups ?? {};
      link = serve({
        boxes: [box],
        key,
        say: () => {},
        signal: stop.signal,
        store: new Store(disk, 0),
        url: new URL(address),
      });
      await card.getByRole("switch", { name: "Lia" }).click();
      await card.getByRole("switch", { checked: true, name: "Lia" }).waitFor();
      await settings.close();

      // Nothing loaded again: the server says that there is one now.
      await tab(ana).click();
      await tab(bruno).click();
      await says(ana, "Está fechada");
      await shoot(ana, "closed");
      let asked = "";
      ana.on("request", (request) => {
        asked = request.url().includes("/picture?") ? request.url() : asked;
      });
      await press(ana, "Abrir área de trabalho");
      await says(ana, "Ao vivo");
      shows("Carta para a Horta Azul");
      await sees(ana, "Carta para a Horta Azul");
      await sees(bruno, "Carta para a Horta Azul");
      await desk(ana).getByText("Vendo agora").getByText("Bruno").waitFor();
      await shoot(ana, "live");
      // And it goes on by itself.
      shows("Contas de março");
      await Promise.all([
        sees(ana, "Contas de março"),
        sees(bruno, "Contas de março"),
      ]);

      // A member has no page of hers, and the picture's own address is no way in.
      await expect(
        caio.evaluate(async (url) => {
          const answer = await fetch(url);
          return [answer.status, await answer.text()];
        }, asked)
      ).resolves.toStrictEqual([403, ""]);
    },
    LATE
  );

  it(
    "is in one person's hands at a time, with all that a keyboard does",
    async () => {
      await press(ana, "Assumir o controle");
      await says(ana, "Você está no controle");
      await says(bruno, "Ana Prado está no controle");
      await expect(desk(bruno).locator("canvas").count()).resolves.toBe(0);
      shows("Uma senha à mostra");
      await sees(ana, "Uma senha à mostra");

      const screen = ana.locator(".desk-screen__hands");
      const area = await screen.boundingBox();
      if (area === null) {
        throw new Error("no screen");
      }
      await ana.mouse.move(area.x + area.width / 2, area.y + area.height / 4);
      await ana.mouse.down();
      await ana.mouse.up();
      const place = `mousemove ${SIZE.width / 2} ${SIZE.height / 4}`;
      await expect
        .poll(() => box.done.filter((one) => one.includes("mouse")))
        .toStrictEqual(
          expect.arrayContaining([`${place} mousedown 1`, `${place} mouseup 1`])
        );
      await ana.mouse.wheel(0, 120);
      await expect.poll(() => box.done.at(-1)).toContain("--repeat 3 5");
      box.done.length = 0;

      await ana.keyboard.type("Oi, Ca");
      await ana.keyboard.insertText("ção");
      await typesThere("Oi, Cação");
      // A key held down is each of its repeats.
      for (let n = 0; n < 12; n += 1) {
        // oxlint-disable-next-line no-await-in-loop -- as a keyboard does
        await ana.keyboard.down("Backspace");
      }
      await ana.keyboard.up("Backspace");
      await expect
        .poll(() => box.done.filter((one) => one.endsWith(" BackSpace")).length)
        .toBe(12);
      box.done.length = 0;
      // The app's own shortcuts stay out of it.
      await ana.keyboard.press("Control+k");
      await expect
        .poll(() => box.done.join("\n"))
        .toBe("key --delay 4 ctrl+U006b");
      await expect(ana.getByRole("dialog").count()).resolves.toBe(0);
      box.done.length = 0;

      const sizes: number[] = [];
      ana.on("request", (request) => {
        if (request.url().endsWith("/hands")) {
          sizes.push(request.postData()?.length ?? 0);
        }
      });
      const long = "Linha de um texto comprido, com acentuação. ".repeat(110);
      await ana.evaluate(async (text) => {
        await navigator.clipboard.writeText(text);
      }, long);
      await ana.keyboard.press("ControlOrMeta+v");
      await typesThere(long);
      expect(sizes.length).toBeGreaterThan(2);
      expect(Math.max(...sizes)).toBeLessThan(2400);
      await shoot(ana, "mine");
      // What is copied there is pasted there, until something is copied here.
      await ana.keyboard.press("Control+c");
      await ana.keyboard.press("Control+v");
      await expect
        .poll(() => box.done)
        .toStrictEqual([
          "key --delay 4 ctrl+U0063",
          "key --delay 4 ctrl+U0076",
        ]);
      box.done.length = 0;
      const title = desk(ana).getByRole("heading").first();
      const words = (await title.textContent()) ?? "";
      await title.click({ clickCount: 3 });
      await ana.keyboard.press("ControlOrMeta+c");
      await screen.click();
      await ana.keyboard.press("ControlOrMeta+v");
      await expect.poll(typedThere, { timeout: 20_000 }).toContain(words);
      box.done.length = 0;

      // And the keyboard has a way out.
      await screen.click();
      await ana.keyboard.press("Control+Alt+Enter");
      await expect(
        ana.evaluate(() => document.activeElement?.textContent)
      ).resolves.toBe("Devolver");
    },
    LATE
  );

  it(
    "stops at what wasn't confirmed, and says so",
    async () => {
      box.done.length = 0;
      fate.hands = async (route) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 500);
        });
        await isLost(route);
      };
      await ana.locator(".desk-screen__hands").click();
      await ana.keyboard.type("segredo");
      const alert = desk(ana).getByRole("alert");
      await alert.filter({ hasText: "Confira a tela" }).waitFor();
      fate.hands = goesOn;
      await ana.keyboard.type(" e mais");
      await shoot(ana, "stopped");
      expect(typedThere()).toBe("");
      await press(ana, "Continuar");
      await ana.keyboard.type("de novo");
      await typesThere("de novo");

      // A press that got there, though its answer didn't come back. The pointer
      // is over it already, so that the press goes by itself.
      await moves();
      box.done.length = 0;
      fate.hands = async (route) => {
        await route.fetch();
        await isLost(route);
      };
      await ana.mouse.down();
      await alert.filter({ hasText: "Confira a tela" }).waitFor();
      await ana.mouse.up();
      fate.hands = goesOn;
      expect(isDownThere()).toBeTruthy();
      await press(ana, "Continuar");
      await moves();
      expect(wasDragged()).toBeFalsy();
    },
    LATE
  );

  it(
    "drags nothing for who left the tab before a button was let go, and came back",
    async () => {
      // Its release never got there, and she leaves without going on.
      await moves();
      box.done.length = 0;
      await ana.mouse.down();
      await expect.poll(isDownThere).toBeTruthy();
      fate.hands = isLost;
      await ana.mouse.up();
      await desk(ana)
        .getByRole("alert")
        .filter({ hasText: "Confira a tela" })
        .waitFor();
      await ana.getByRole("tab", { name: "Perfil" }).click();
      await desk(ana).waitFor({ state: "detached" });
      fate.hands = goesOn;
      await tab(ana).click();
      await says(ana, "Você está no controle");
      expect(isDownThere()).toBeTruthy();
      await moves();
      expect(wasDragged()).toBeFalsy();
    },
    LATE
  );

  it(
    "drags nothing for a page loaded again with a button down",
    async () => {
      await moves();
      box.done.length = 0;
      await ana.mouse.down();
      await expect.poll(isDownThere).toBeTruthy();
      await ana.reload();
      await ana.mouse.up();
      await tab(ana).click();
      await says(ana, "Você está no controle");
      expect(isDownThere()).toBeTruthy();
      await moves();
      expect(wasDragged()).toBeFalsy();
    },
    LATE
  );

  it(
    "is still used under the words that no picture comes",
    async () => {
      fate.picture = isLost;
      shows("Nada");
      const lost = ana.locator(".desk-screen__lost");
      await lost.filter({ hasText: "Sem imagem" }).waitFor();
      const at = await lost.boundingBox();
      if (at === null) {
        throw new Error("no words");
      }
      box.done.length = 0;
      await ana.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await expect
        .poll(() => box.done.filter((one) => one.includes("mousedown")))
        .toHaveLength(1);
      fate.picture = goesOn;
      await sees(ana, "Nada");
    },
    LATE
  );

  it(
    "is given back, taken by another, and lost with their role",
    async () => {
      shows("Carta para a Horta Azul");
      await press(ana, "Devolver");
      await shoot(ana, "return");
      await ana.getByRole("button", { name: "Devolver como está" }).click();
      await sees(bruno, "Carta para a Horta Azul");
      await press(bruno, "Assumir o controle");
      await says(ana, "Bruno Lima está no controle");
      await sees(bruno, "Carta para a Horta Azul");
      await shoot(ana, "theirs");

      const { rows } = await server.admin.query<{ id: string; name: string }>(
        "SELECT id, name FROM people"
      );
      const idOf = (name: string): string =>
        rows.find((one) => one.name === name)?.id ?? "";
      await new PostgresAdministration(server.admin).setBaseRole(
        idOf("Ana Prado"),
        idOf("Bruno Lima"),
        "member"
      );
      await says(bruno, "não está disponível agora");
      await expect(desk(bruno).locator("canvas").count()).resolves.toBe(0);
      await shoot(bruno, "gone");
      await says(ana, "sem que a tela fosse devolvida");
      await expect(desk(ana).locator("canvas").count()).resolves.toBe(0);
      await shoot(ana, "hidden");
      await press(ana, "Assumir e conferir");
      await sees(ana, "Carta para a Horta Azul");

      await press(ana, "Fechar área de trabalho");
      const asks = ana.getByRole("dialog");
      await asks.getByText("os arquivos salvos estarão lá").waitFor();
      await asks
        .getByRole("button", { name: "Fechar área de trabalho" })
        .click();
      await says(ana, "Está fechada");
      expect(box.env).toBeUndefined();

      for (const typed of ["segredo", "de novo", "comprido"]) {
        expect(server.log()).not.toContain(typed);
      }
    },
    LATE
  );
});
