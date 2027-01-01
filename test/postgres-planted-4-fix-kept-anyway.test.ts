// The files of an agent's desktop in the app's real page on the built server
// (out/), on PostgreSQL, in Chromium: what may be done when they aren't the last
// known, when they can't be kept, to erase them, and when their machine is
// removed. Three people, each in a language of the app, with the keyboard alone.
// The link and the store are the real ones, and the desktop is only an object
// (helpers/fake-desk.ts). Needs `npm run build`, Chromium (Playwright) and
// Docker: runs only with POSTGRES_PROOF=1. DESK_FILES_SHOTS=<folder> keeps
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import en from "../locales/en.json";
import pt from "../locales/pt.json";
import tr from "../locales/tr.json";
import { PostgresComputers } from "../src/core/postgres/computers";
import { PostgresPeople } from "../src/core/postgres/people";
import { Runners } from "../src/core/runners/runners.ts";
import { serve } from "../src/runner/serve.ts";
import { Store } from "../src/runner/store.ts";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { packageOf } from "./helpers/fake-box";
import {
  firstNavigation,
  joinByInvite,
  reloadToPrepare,
} from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { makeAgent } from "./helpers/make-agent";
import { pageErrors } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";
import { ProbeDesk, ProbeStore } from "./helpers/probe-desk";

const LATE = 240_000;
const SHOTS = process.env.DESK_FILES_SHOTS ?? "";
const FIELD = ".composer__field textarea";
const WIDE = { height: 860, width: 1280 };
const PHONE = { height: 780, width: 390 };
const MACHINE = "Servidor principal";
const ready = builtServerReady && existsSync(chromium.executablePath());

type Key = keyof typeof pt & keyof typeof tr;
type Lang = "en" | "pt" | "tr";
const WORDS: Record<Lang, Record<Key, string>> = { en, pt, tr };
interface Someone {
  lang: Lang;
  page: Page;
}

const said = (
  lang: Lang,
  key: Key,
  values: Record<string, string> = {}
): string => {
  let words = WORDS[lang][key];
  for (const [name, value] of Object.entries(values)) {
    words = words.replaceAll(`{${name}}`, value);
  }
  return words;
};
// The longest part of it without a value that only the server knows.
const partOf = (lang: Lang, key: Key): string => {
  const parts = said(lang, key).split(/\{\w+\}/u);
  const [longest = ""] = parts.toSorted((a, b) => b.length - a.length);
  return longest.trim();
};

const focused = async (page: Page): Promise<string> =>
  await page.evaluate(
    () => document.activeElement?.textContent.trim() ?? "nothing"
  );

// As somebody without a mouse gets there, from wherever the focus is.
const reach = async (page: Page, name: string): Promise<void> => {
  const met: string[] = [];
  for (let n = 0; n < 150; n += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one stop after the other
    const here = await focused(page);
    if (here === name) {
      return;
    }
    met.push(here.slice(0, 40));
    // oxlint-disable-next-line no-await-in-loop -- as above
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never got to "${name}": ${met.slice(-40).join(" | ")}`);
};
const press = async (page: Page, name: string): Promise<void> => {
  await page
    .getByRole("button", { exact: true, name })
    .and(page.locator(":enabled"))
    .first()
    .waitFor();
  await reach(page, name);
  await page.keyboard.press("Enter");
};

const desk = ({ page }: Someone): Locator => page.locator(".desk-view");
const does = async (one: Someone, key: Key): Promise<void> => {
  await press(one.page, said(one.lang, key));
};
const says = async (one: Someone, words: string): Promise<void> => {
  await desk(one).getByRole("status").filter({ hasText: words }).waitFor();
};
const dialog = ({ page }: Someone): Locator => page.getByRole("dialog");

describe.skipIf(!ready)("the files of a desktop, in the browser", () => {
  let server: BuiltServer;
  let browser: Browser;
  let computers: PostgresComputers;
  let ana: Someone;
  let bruno: Someone;
  let derya: Someone;
  let link: Promise<void> | undefined;
  let stop = new AbortController();
  let key = "";
  let disk = "";
  let away = "";
  const box = new ProbeDesk({
    kept: true,
    late: true,
    name: "4-fix-kept-anyway",
  });
  const ids: Record<string, string> = {};
  const wrong: (() => string[])[] = [];

  const idOf = (name: string): string => ids[name] ?? "";
  const everyone = (): Someone[] => [ana, bruno, derya];
  const all = async (work: (one: Someone) => Promise<void>): Promise<void> => {
    await Promise.all(everyone().map(work));
  };
  const allSay = async (which: Key): Promise<void> => {
    await all(async (one) => {
      await says(one, partOf(one.lang, which));
    });
    box.notes(`the pages say ${which}`);
  };

  // On a phone and on a computer, with nothing past the edge.
  const shoot = async (
    name: string,
    who: Someone[] = everyone()
  ): Promise<void> => {
    await Promise.all(
      who.map(async ({ lang, page }) => {
        for (const [size, viewport] of Object.entries({ PHONE, WIDE })) {
          // oxlint-disable-next-line no-await-in-loop -- one width, then the other
          await page.setViewportSize(viewport);
          // oxlint-disable-next-line no-await-in-loop -- as above
          const past = await pastTheEdge(page, {
            parts: ".desk-view *, [role=dialog] *",
          });
          expect({ lang, name, past, size }).toStrictEqual({
            lang,
            name,
            past: [],
            size,
          });
          if (SHOTS !== "") {
            // oxlint-disable-next-line no-await-in-loop -- as above
            await page.evaluate(() => {
              document
                .querySelector(".desk-view, [data-runner]")
                ?.scrollIntoView({ block: "center" });
            });
            // oxlint-disable-next-line no-await-in-loop -- as above
            await page.screenshot({
              animations: "disabled",
              path: path.join(SHOTS, `${name}-${lang}-${size}.png`),
            });
          }
        }
      })
    );
  };

  // Everybody is asked, in their own words, with the way out already chosen. One
  // of them goes on, and the others leave it as it is.
  const confirms = async (
    who: Someone,
    { act, body, shot }: { act: Key; body: Key; shot: string }
  ): Promise<void> => {
    await all(async (one) => {
      await does(one, act);
      await dialog(one).getByText(partOf(one.lang, body)).first().waitFor();
      await expect(focused(one.page)).resolves.toBe(
        said(one.lang, "ui.dialogs.cancel")
      );
    });
    await shoot(shot);
    await all(async (one) => {
      if (one !== who) {
        // On Cancel, which is what has the focus.
        await one.page.keyboard.press("Enter");
        await dialog(one).waitFor({ state: "detached" });
      }
    });
    await reach(who.page, said(who.lang, act));
    await who.page.keyboard.press("Enter");
    await dialog(who).waitFor({ state: "detached" });
  };

  const connect = (): void => {
    stop = new AbortController();
    link = serve({
      boxes: [box],
      key,
      say: () => {},
      signal: stop.signal,
      store: new ProbeStore(disk, {}),
      url: new URL(server.url),
    });
  };
  const disconnect = async (): Promise<void> => {
    stop.abort();
    await link;
    link = undefined;
  };

  // The only copy on that machine.
  const copy = (): string => {
    const [name, ...others] = readdirSync(disk);
    if (name === undefined || others.length > 0) {
      throw new Error("Not one copy");
    }
    return name;
  };
  const kept = async (agentId: string): Promise<string | undefined> => {
    const owner = { agent: agentId, installation: server.id };
    const found = await new Store(disk, 0).find(owner);
    return found?.id;
  };
  // One that the server knows nothing of, as from another day of that machine.
  const puts = async (agentId: string, desktop: string): Promise<void> => {
    const bytes = packageOf(desktop);
    await new Store(disk, 0).save(
      { agent: agentId, installation: server.id },
      { id: `unknown-${desktop.length}`, n: 50 },
      async (to) => {
        await pipeline(Readable.from([bytes]), to);
        return bytes.length;
      }
    );
  };

  const goes = async (hash: string, tab?: Key): Promise<void> => {
    await all(async ({ lang, page }) => {
      // Only what comes after the # changes: nothing is asked for until the reload.
      await page.goto(`${server.url}/${hash}`);
      await reloadToPrepare(page);
      if (tab !== undefined) {
        const name = said(lang, tab);
        await page.getByRole("tab", { exact: true, name }).waitFor();
        await reach(page, name);
        await page.keyboard.press("Enter");
      }
    });
  };
  const opens = async (one: Someone): Promise<void> => {
    await does(one, "ui.desk.open");
  };
  // Closed by its button, with this in its folder.
  const leaves = async (one: Someone, desktop: string): Promise<void> => {
    await allSay("ui.desk.live");
    box.desktop = desktop;
    await does(one, "ui.desk.close");
    await dialog(one).waitFor();
    await reach(one.page, said(one.lang, "ui.desk.close"));
    await one.page.keyboard.press("Enter");
  };

  const archives = async ({ page }: Someone, name: string): Promise<void> => {
    await page.getByRole("button", { name: "Mais ações" }).click();
    await page.locator(".menu").getByText("Arquivar", { exact: true }).click();
    await page
      .getByRole("button", { exact: true, name: `Arquivar ${name}` })
      .click();
  };

  beforeAll(async () => {
    disk = mkdtempSync(path.join(tmpdir(), "desk-files-"));
    away = mkdtempSync(path.join(tmpdir(), "desk-away-"));
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({});
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch({ headless: true });

    const newPage = async (): Promise<Page> => {
      const context = await browser.newContext({
        colorScheme: "light",
        locale: "pt-BR",
        reducedMotion: "reduce",
        serviceWorkers: "block",
        viewport: WIDE,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      wrong.push(pageErrors(page));
      return page;
    };
    const page = await newPage();
    ana = { lang: "pt", page };
    await firstNavigation(
      page,
      /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
    );
    await page.locator("form button").first().click();
    await page.locator(FIELD).waitFor();
    await makeAgent(page, "Lia");
    await makeAgent(page, "Teo");

    const people = new PostgresPeople(server.admin);
    const known = await people.people();
    const owner = known.find(({ role }) => role === "owner");
    if (owner === undefined) {
      throw new Error("no owner");
    }
    const comes = async (name: string, lang: Lang): Promise<Someone> => {
      const invite = await people.createInvite(owner, { role: "admin" });
      const theirs = await newPage();
      await joinByInvite(theirs, `${server.url}/?invite=${invite.code}`, name);
      await theirs.locator(FIELD).waitFor();
      await server.admin.query(
        "UPDATE people SET prefs = prefs || jsonb_build_object('language', $2::text) WHERE name = $1",
        [name, lang]
      );
      return { lang, page: theirs };
    };
    bruno = await comes("Bruno Lima", "en");
    derya = await comes("Derya Kaya", "tr");

    computers = new PostgresComputers(server.admin, {
      runners: new Runners(),
      server: server.url,
    });
    const { rows } = await server.admin.query<{ id: string; name: string }>(
      "SELECT id, name FROM agents"
    );
    for (const { id, name } of rows) {
      ids[name] = id;
    }
    for (const name of ["Lia", "Teo"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person does
      await computers.setAccess(owner.id, {
        agentId: idOf(name),
        allowed: true,
      });
    }
    ({ key } = await computers.add(owner.id, MACHINE));
    connect();
  }, 300_000);

  // One story, told in order: there is one machine, with room for one desktop,
  // and each case goes on from what the one before left in it. After one that
  // fails, the others would only say again that it did.
  let failed = "";
  beforeEach(({ skip, task }) => {
    skip(
      failed !== "" && failed !== task.name,
      `goes on from "${failed}", which failed`
    );
  });
  afterEach(({ task }) => {
    if (task.result?.state === "fail") {
      failed = task.name;
    }
  });

  afterAll(async () => {
    await disconnect();
    await browser?.close();
    await server?.clean();
    for (const folder of [disk, away]) {
      rmSync(folder, { force: true, recursive: true });
    }
  }, LATE);

  it(
    "can't be kept, and it is closed without them only when somebody says so",
    async () => {
      await goes(`#/agent/${idOf("Lia")}`, "ui.desk.title");
      await opens(ana);
      await leaves(ana, "a letter");
      await allSay("ui.desk.closed");

      await opens(bruno);
      await allSay("ui.desk.live");
      expect(box.desktop).toBe("a letter");
      box.unkept = "too-big";
      await leaves(bruno, "a longer letter");
      await all(async (one) => {
        await desk(one)
          .getByRole("alert")
          .filter({ hasText: said(one.lang, "ui.desk.unkept") })
          .waitFor();
      });
      expect(box.env).toBeDefined();
      await shoot("unkept");
      await confirms(derya, {
        act: "ui.desk.closeAnyway",
        body: "ui.desk.closeAnywayBody",
        shot: "close-anyway",
      });
      await allSay("ui.desk.closed");
      // The pages say so before its machine is done: on its way out it tries once
      // more to keep them. That try has to fail too.
      await expect.poll(() => box.env).toBeUndefined();
      box.unkept = undefined;
      // What was kept before is what there is.
      await opens(ana);
      await allSay("ui.desk.live");
      expect(box.desktop).toBe("a letter");
      await leaves(ana, "a letter");
      await allSay("ui.desk.closed");
    },
    LATE
  );

  it(
    "aren't the last known, and somebody chooses what it opens with",
    async () => {
      const name = copy();
      renameSync(path.join(disk, name), path.join(away, name));
      await opens(ana);
      await allSay("ui.desk.asksGone");
      await shoot("gone");
      // Whoever has that machine put them back.
      renameSync(path.join(away, name), path.join(disk, name));
      await does(bruno, "ui.desk.retry");
      await allSay("ui.desk.live");
      expect(box.desktop).toBe("a letter");
      await leaves(bruno, "a letter");
      await allSay("ui.desk.closed");

      await puts(idOf("Lia"), "from another day");
      await opens(ana);
      await allSay("ui.desk.asksOther");
      await shoot("other");
      await does(derya, "ui.desk.use");
      await allSay("ui.desk.live");
      expect(box.desktop).toBe("from another day");
      await leaves(derya, "from another day");
      await allSay("ui.desk.closed");

      await puts(idOf("Lia"), "from the day before");
      await opens(ana);
      await allSay("ui.desk.asksOther");
      await confirms(bruno, {
        act: "ui.desk.beginEmpty",
        body: "ui.desk.beginEmptyOther",
        shot: "begin-empty",
      });
      await allSay("ui.desk.live");
      expect(box.desktop).toBe("");
      await leaves(bruno, "begun again");
      await allSay("ui.desk.closed");

      // The last known, damaged: nothing opens in their place before they are
      // erased.
      const damage = "nothing the link would write";
      writeFileSync(path.join(disk, copy()), damage);
      await opens(ana);
      await ana.page.getByText(said("pt", "core.desks.spoiled")).waitFor();
      await allSay("ui.desk.closed");
      await confirms(derya, {
        act: "ui.desk.erase",
        body: "ui.desk.eraseBody",
        shot: "erase-damaged",
      });
      await expect.poll(() => readdirSync(disk)).toStrictEqual([]);
      // Until the server knows that they are gone it asks for that again, and the
      // next one would go too.
      await expect
        .poll(async () => {
          const { rowCount } = await server.admin.query(
            "SELECT 1 FROM desk_erasures"
          );
          return rowCount;
        })
        .toBe(0);

      // One that nobody here knew of, damaged too.
      await puts(idOf("Lia"), "from who knows when");
      writeFileSync(path.join(disk, copy()), damage);
      await opens(ana);
      await allSay("ui.desk.asksSpoiled");
      await shoot("spoiled");
      await confirms(ana, {
        act: "ui.desk.beginEmpty",
        body: "ui.desk.beginEmptySpoiled",
        shot: "begin-empty-spoiled",
      });
      await allSay("ui.desk.live");
      expect(box.desktop).toBe("");
      await leaves(ana, "Lia's");
      await allSay("ui.desk.closed");
    },
    LATE
  );

  it(
    "are erased by whoever may, also of an agent that was put away",
    async () => {
      await expect(kept(idOf("Lia"))).resolves.toBeDefined();
      await shoot("kept");
      await confirms(derya, {
        act: "ui.desk.erase",
        body: "ui.desk.eraseBody",
        shot: "erase",
      });
      await all(async (one) => {
        await desk(one)
          .getByText(said(one.lang, "ui.desk.keptThere"))
          .waitFor({ state: "detached" });
      });
      // The pages stop saying that they are there before its machine erases them.
      await expect.poll(async () => await kept(idOf("Lia"))).toBeUndefined();
      // The button went with them, and the keyboard is still on the desktop's.
      // It gets there once the desktop has closed.
      await expect
        .poll(async () => await focused(derya.page), { timeout: 20_000 })
        .toBe(said("tr", "ui.desk.open"));

      await opens(ana);
      await leaves(ana, "Lia's again");
      await allSay("ui.desk.closed");
      await archives(ana, "Lia");
      await allSay("ui.desk.archived");
      await shoot("archived");
      await confirms(bruno, {
        act: "ui.desk.erase",
        body: "ui.desk.eraseBody",
        shot: "erase-archived",
      });
      await expect.poll(async () => await kept(idOf("Lia"))).toBeUndefined();
      await allSay("ui.desk.gone");
    },
    LATE
  );

  it(
    "are said of a person before they are removed, and erased after",
    async () => {
      const people = new PostgresPeople(server.admin);
      const known = await people.people();
      const owner = known.find(({ role }) => role === "owner");
      if (owner === undefined) {
        throw new Error("no owner");
      }
      const invite = await people.createInvite(owner, { role: "admin" });
      const context = await browser.newContext({ serviceWorkers: "block" });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await joinByInvite(
        page,
        `${server.url}/?invite=${invite.code}`,
        "Caio Reis"
      );
      await page.locator(FIELD).waitFor();
      await server.admin.query(
        "UPDATE people SET prefs = prefs || jsonb_build_object('language', 'en') WHERE name = 'Caio Reis'"
      );
      const caio: Someone = { lang: "en", page };
      await page.goto(`${server.url}/#/agent/${idOf("Teo")}`);
      await reloadToPrepare(page);
      const tab = said("en", "ui.desk.title");
      await page.getByRole("tab", { exact: true, name: tab }).click();
      await opens(caio);
      await says(caio, partOf("en", "ui.desk.live"));
      box.desktop = "Teo's";
      await does(caio, "ui.desk.take");
      await expect
        .poll(async () => {
          const { rowCount } = await server.admin.query(
            "SELECT 1 FROM activity WHERE kind = 'desk.taken' AND target = $1",
            [idOf("Teo")]
          );
          return rowCount;
        })
        .toBe(1);

      await goes("#/people");
      const name = "Caio Reis";
      // Only the owner removes an administrator.
      await ana.page
        .locator(`[data-person="${name}"] select`)
        .selectOption("member");
      await all(async (one) => {
        // Its row says the name, and only a reader hears it on the button.
        const remove = said(one.lang, "ui.people.removeName2", { name });
        const button = one.page.getByRole("button", {
          exact: true,
          name: remove,
        });
        await button.focus();
        await one.page.keyboard.press("Enter");
        const took = { agents: "Teo", name };
        await dialog(one)
          .getByText(said(one.lang, "ui.personRemoval.took", took))
          .waitFor();
        await expect(focused(one.page)).resolves.toBe(
          said(one.lang, "ui.dialogs.cancel")
        );
      });
      await shoot("remove-person");
      await all(async (one) => {
        if (one !== derya) {
          await one.page.keyboard.press("Enter");
          await dialog(one).waitFor({ state: "detached" });
        }
      });
      await reach(derya.page, said("tr", "ui.personRemoval.erase"));
      await derya.page.keyboard.press("Enter");
      await all(async (one) => {
        await one.page
          .locator(`[data-person="${name}"]`)
          .waitFor({ state: "detached" });
      });
      await expect.poll(() => box.env).toBeUndefined();
      await expect.poll(async () => await kept(idOf("Teo"))).toBeUndefined();
      await context.close();
    },
    LATE
  );

  it(
    "are said before their machine is removed, and erased there first",
    async () => {
      await goes(`#/agent/${idOf("Teo")}`, "ui.desk.title");
      await opens(ana);
      await leaves(ana, "Teo's");
      await allSay("ui.desk.closed");
      await goes("#/people");
      const asks = async (one: Someone, last: Key): Promise<void> => {
        await press(
          one.page,
          `${said(one.lang, "ui.computers.remove")} ${MACHINE}`
        );
        const holds = said(one.lang, "ui.computers.holds", { names: "Teo" });
        await dialog(one).getByText(holds, { exact: true }).waitFor();
        await dialog(one).getByText(said(one.lang, last)).waitFor();
        await expect(focused(one.page)).resolves.toBe(
          said(one.lang, "ui.dialogs.cancel")
        );
      };
      const never = async (): Promise<void> => {
        await all(async (one) => {
          await one.page.keyboard.press("Enter");
          await dialog(one).waitFor({ state: "detached" });
        });
      };

      // A server that starts again knows at once that it isn't there.
      await disconnect();
      await server.stop();
      await server.start({});
      await goes("#/people");
      await all(async (one) => {
        await one.page
          .locator("[data-runner]")
          .getByText(said(one.lang, "ui.computers.off"), { exact: true })
          .waitFor();
        await asks(one, "ui.computers.holdsOff");
        // Nothing there can be erased from here.
        await expect(
          dialog(one)
            .getByRole("button", {
              name: said(one.lang, "ui.computers.removeAndErase"),
            })
            .count()
        ).resolves.toBe(0);
      });
      await shoot("remove-disconnected");
      await never();

      connect();
      await all(async (one) => {
        await one.page
          .locator("[data-runner]")
          .getByText(said(one.lang, "ui.computers.on"), { exact: true })
          .waitFor();
        await asks(one, "ui.computers.holdsOn");
      });
      await shoot("remove");
      await expect(kept(idOf("Teo"))).resolves.toBeDefined();
      await reach(derya.page, said("tr", "ui.computers.removeAndErase"));
      await derya.page.keyboard.press("Enter");
      await all(async (one) => {
        await one.page.locator("[data-runner]").waitFor({ state: "detached" });
      });
      expect(readdirSync(disk)).toStrictEqual([]);
      expect(wrong.flatMap((ofPage) => ofPage())).toStrictEqual([]);
      expect(server.log()).not.toContain("a letter");
    },
    LATE
  );
});
