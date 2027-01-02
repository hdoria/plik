// Leaving a conversation halfway up and coming back, in the desktop app and on a server's page, also when the message
// being read goes away: laid out and scrolled by a real browser, on the screen's own code
// (test/fixtures/conversation-return.tsx). With a server and a database: test/postgres-reading-places.test.ts. Playwright's
// Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Talk } from "./fixtures/conversation-return";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    talk?: Talk;
    tellWheel?: () => Promise<void>;
    way?: { first: number | undefined; top: number }[];
    wheelHeard?: Promise<void>;
  }
}

const FIXTURE = "test/fixtures/conversation-return.tsx";
const launch = async (): Promise<Browser | undefined> => {
  try {
    return await chromium.launch(
      existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }
    );
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({
  // A busy machine takes its time to load the page and lay it out; a check that passes ends at once.
  expect: { poll: { timeout: 15_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

// What the page's `talk` answers, asked from here.
const where = async (page: Page): Promise<ReturnType<Talk["where"]>> => {
  const seen = await page.evaluate(() => window.talk?.where());
  if (!seen) {
    throw new Error("The page has no conversation");
  }
  return seen;
};
// How far the first message on the screen is from the top of the list, to the fraction of a pixel.
const exactly = async (page: Page): Promise<number> => {
  const { row } = await where(page);
  return await page.evaluate((id) => {
    const list = document.querySelector(".messages");
    const top = list
      ?.querySelector(`:scope > [data-id="${id}"]`)
      ?.getBoundingClientRect().top;
    return (top ?? Number.NaN) - (list?.getBoundingClientRect().top ?? 0);
  }, row);
};
const asked = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.talk?.asks);
const unread = async (page: Page): Promise<number | undefined> =>
  await page.evaluate(() => window.talk?.unread());
const open = async (page: Page, id: string): Promise<void> => {
  await page.evaluate((to) => {
    window.talk?.open(to);
  }, id);
  await page.waitForSelector(`.messages > [data-id]`);
};
const remove = async (page: Page, ids: string[]): Promise<void> => {
  await page.evaluate((gone) => {
    window.talk?.remove(gone);
  }, ids);
};
const arrive = async (page: Page, n: number): Promise<void> => {
  await page.evaluate((at) => {
    window.talk?.arrive(at);
  }, n);
};
// The page, once it has its `talk`.
const untilTalk = async (
  page: Page,
  go: () => Promise<unknown>
): Promise<void> => {
  await untilReady(page, "window.talk", async () => {
    await go();
    await page.waitForFunction(() => window.talk !== undefined);
  });
};
// The app opens again: only the latest messages are there, and what was read is still kept.
const restart = async (page: Page): Promise<void> => {
  await untilTalk(page, async () => await page.reload());
};
const readUpTo = async (page: Page, id: string): Promise<void> => {
  await page.evaluate(async (row) => {
    await window.talk?.readUpTo(row);
  }, id);
  await expect
    .poll(async () => await where(page))
    .toMatchObject({ offset: -10, row: id });
};
// What the page keeps in the browser about where each conversation was left.
const kept = async (page: Page): Promise<Record<string, unknown>> => {
  const pairs = await page.evaluate(() => Object.entries(localStorage));
  return Object.fromEntries(
    pairs
      .filter(([key]) => key.startsWith("popos.places."))
      .map(([key, value]): [string, unknown] => [
        key,
        JSON.parse(String(value)),
      ])
  );
};
const RAVEN = "popos.places./ raven.reading";
// The simple screen between people: in a group, and with one other person alone.
const TALKS = ["web&leve&team", "web&leve&pair"];
// Where the person stopped, too far back when a conversation only goes back 150 messages.
const FAR = { [RAVEN]: { "chat/long": { id: "long-5" } } };
// The last hundred messages of the conversation: runs with nothing new, all in one line, but for as many at the end.
const mostlyRuns = (said: number): string =>
  Array.from({ length: 100 - said }, (_, n) => 160 + n).join(",");
// A person's own hand on the list, which the page can't tell from a real one.
const wheel = async (page: Page, by: number): Promise<void> => {
  await page.locator(".messages").hover();
  await page.mouse.wheel(0, by);
};
const middle = async (page: Page): Promise<{ x: number; y: number }> => {
  const box = await page.locator(".messages").boundingBox();
  if (!box) {
    throw new Error("The list is not on the screen");
  }
  // Of what is on the screen of it: without its styles, the list is taller than that.
  const top = Math.max(0, box.y);
  const bottom = Math.min(
    box.y + box.height,
    page.viewportSize()?.height ?? Infinity
  );
  return { x: box.x + box.width / 2, y: (top + bottom) / 2 };
};
const focusList = async (page: Page): Promise<void> => {
  await page.locator(".messages").evaluate((list: HTMLElement) => {
    list.tabIndex = -1;
    list.focus();
  });
};
// The ways there are to scroll, whether the list has something to scroll or not.
const HANDS = {
  finger: async (page: Page, up: boolean, rests = false): Promise<void> => {
    const touch = await page.context().newCDPSession(page);
    await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    const { x, y: half } = await middle(page);
    const steps = [-150, -100, -50, 0, 50, 100, 150].map((by) => half + by);
    const [from = 0, ...moves] = up ? steps : steps.toReversed();
    // Chromium reads how fast the finger leaves, and which way, from when each touch was: when it got there, if nobody
    // says. A busy machine sends them unevenly, and on macOS two that get there 4 ms apart, after a wait of 50 ms and
    // before one of 34, read as a finger that turned back: the list glides up, past where it was. So each says when it
    // was, at the same pace however late it is sent, and none is later than now. On the way down that pace is fast enough
    // for the list to glide past where the page changes the rows it draws.
    const pace = up ? 0.016 : 0.008;
    let at = Date.now() / 1000 - steps.length * pace;
    const tell = async (
      type: "touchEnd" | "touchMove" | "touchStart",
      touchPoints: { x: number; y: number }[]
    ): Promise<void> => {
      await touch.send("Input.dispatchTouchEvent", {
        timestamp: at,
        touchPoints,
        type,
      });
      at += pace;
    };
    await tell("touchStart", [{ x, y: from }]);
    for (const y of moves) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one step after the other
      await tell("touchMove", [{ x, y }]);
    }
    if (rests) {
      await wait(100);
      at += 0.1;
    }
    await tell("touchEnd", []);
  },
  key: async (page: Page, up: boolean): Promise<void> => {
    await focusList(page);
    await page.keyboard.press(up ? "PageUp" : "PageDown");
  },
  wheel: async (page: Page, up: boolean): Promise<void> => {
    await wheel(page, up ? -300 : 300);
  },
};
// The page hears of the next turn of the wheel only a while later, as on a busy machine. The while goes by here: the
// page's own time may be standing still.
const tellWheelLate = async (page: Page): Promise<void> => {
  await page.exposeFunction("tellWheel", async () => {
    await wait(400);
    await page.locator(".messages").evaluate((list) => {
      list.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: -300 })
      );
    });
  });
  await page.evaluate(() => {
    window.addEventListener(
      "wheel",
      (event) => {
        event.stopImmediatePropagation();
        void window.tellWheel?.();
      },
      { capture: true, once: true, passive: true }
    );
  });
};
// The same hand, told of again and again: a key already down repeats.
const HELD = {
  key: async (page: Page): Promise<void> => {
    await focusList(page);
    await page.keyboard.down("PageUp");
  },
  // Over once the page heard of it, which the browser doesn't wait for: with its time moved on before that, the turns are
  // further apart than they were made, and the page rightly takes the next one for another movement.
  wheel: async (page: Page): Promise<void> => {
    await page.evaluate(() => {
      window.wheelHeard = new Promise((resolve) => {
        window.addEventListener(
          "wheel",
          () => {
            resolve();
          },
          { once: true, passive: true }
        );
      });
    });
    await wheel(page, -300);
    await page.evaluate(async () => {
      await window.wheelHeard;
    });
  },
};
const listTop = async (page: Page): Promise<number> =>
  await page.locator(".messages").evaluate((list) => list.scrollTop);
// As when the scrollbar is dragged: no wheel, finger or key.
const scrollTo = async (page: Page, top: number): Promise<void> => {
  await page.locator(".messages").evaluate((list, to) => {
    list.scrollTop = to;
  }, top);
};
const refuse = async (page: Page, on: boolean): Promise<void> => {
  await page.evaluate((yes) => {
    window.talk?.refuse(yes);
  }, on);
};
const refusals = async (page: Page): Promise<number> => {
  const asks = await asked(page);
  return asks?.filter((ask) => ask === "refused").length ?? 0;
};
// The network goes and comes back, which the browser tells the page.
const reconnect = async (page: Page): Promise<void> => {
  await page.context().setOffline(true);
  await page.context().setOffline(false);
};
// Where the person stopped, with a last page that is one line of runs, or that and a few rows. It opens again with no
// answer for what is further back, and time that these tests can move.
const openLost = async (page: Page, id = "long-30"): Promise<void> => {
  await readUpTo(page, id);
  await open(page, "other");
  await page.clock.install();
  await restart(page);
  await refuse(page, true);
  await open(page, "long");
  await expect.poll(async () => await refusals(page)).toBe(1);
};
// The rows the list has: of a long conversation, only those around what is on the screen (src/renderer/src/virtual-rows.ts).
const drawn = async (page: Page): Promise<string> =>
  await page.evaluate(() => {
    const rows = document.querySelectorAll<HTMLElement>(
      ".messages > [data-id]"
    );
    const ids = [...rows].map((row) => row.dataset.id);
    return `${ids.length} rows, from ${ids[0]} to ${ids.at(-1)}`;
  });
// How far down the screen a message is: the first of the last page, or another.
const topOf = async (page: Page, id = "long-160"): Promise<number> => {
  const top = await page.evaluate(
    (message) =>
      document
        .querySelector(`.messages > [data-id$="${message}"]`)
        ?.getBoundingClientRect().top,
    id
  );
  if (top === undefined) {
    throw new Error(`${id} is not in the list, which has ${await drawn(page)}`);
  }
  return top;
};
// The number of the first message on the screen.
const firstSeen = async (page: Page): Promise<number> => {
  const { row } = await where(page);
  if (row === undefined) {
    throw new Error(`The screen shows none of the list's ${await drawn(page)}`);
  }
  return Number(row.replace("long-", ""));
};
// Reads the first message on the screen for whoever goes down the list from the one that is first now. It has to be
// further down than that one, and not above where the list has been since: one message less is only the top of the screen
// between two. If not, the error says all the way of the list: how far down it was at each scroll, and the first message.
const goingDown = async (page: Page): Promise<() => Promise<number>> => {
  const from = await firstSeen(page);
  await page.locator(".messages").evaluate((list) => {
    const way: NonNullable<Window["way"]> = [];
    const see = (): void => {
      const row = window.talk?.where().row;
      way.push({
        first: row === undefined ? row : Number(row.replace("long-", "")),
        top: Math.round(list.scrollTop),
      });
    };
    see();
    list.addEventListener("scroll", see, { passive: true });
    window.way = way;
  });
  return async () => {
    const way = (await page.evaluate(() => window.way)) ?? [];
    const first = await firstSeen(page);
    const furthest = Math.max(from, ...way.map((seen) => seen.first ?? from));
    if (first <= from || first < furthest - 1) {
      const all = way.map((seen) => `${seen.top} (${seen.first})`).join(" to ");
      throw new Error(
        `The first message on the screen was ${from}, got to ${furthest} and is ${first}. The list went from ${all}`
      );
    }
    return first;
  };
};
// All the times the page asks by itself go by.
const giveUp = async (page: Page): Promise<void> => {
  const before = await refusals(page);
  for (const more of [1, 2, 3, 4, 5]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one wait after the other
    await page.clock.fastForward(16_000);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one wait after the other
    await expect.poll(async () => await refusals(page)).toBe(before + more);
  }
};
// Whatever happens next, the first request was the only one.
const nothingMore = async (page: Page): Promise<void> => {
  await page.clock.fastForward(600_000);
  await reconnect(page);
  await page.waitForTimeout(500);
  await expect(refusals(page)).resolves.toBe(1);
};
const lookFor = async (page: Page, id: string): Promise<void> => {
  await page.evaluate((message) => {
    window.talk?.open("long", message);
  }, id);
  await page.waitForSelector(".messages > [data-id]");
};
const searchFor = async (page: Page, words: string): Promise<void> => {
  await page.evaluate(() => {
    window.talk?.search();
  });
  await page.locator(".search input").fill(words);
  await page.locator(".search").getByText(words).first().click();
};
// The conversation closed, no answer for what is further back, and time that these tests can move.
const close = async (page: Page): Promise<void> => {
  await open(page, "other");
  await page.clock.install();
  await restart(page);
  await refuse(page, true);
};
const lookLost = async (page: Page): Promise<void> => {
  await close(page);
  await lookFor(page, "long-30");
  await expect.poll(async () => await refusals(page)).toBe(1);
};
const inView = async (page: Page, id: string): Promise<void> => {
  await expect(
    page.locator(`.messages > [data-id="${id}"]`).evaluate((row) => {
      const { bottom, top } = row.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    })
  ).resolves.toBeTruthy();
};
const comesTo = async (page: Page, id: string): Promise<void> => {
  await page.waitForSelector(`.messages > .is-flash[data-id="${id}"]`);
  await inView(page, id);
};
const found = async (page: Page, id: string): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate((message) => window.talk?.has(message), id)
    )
    .toBe(true);
};
const deny = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.talk?.refuse(false);
    window.talk?.deny(true);
  });
};
const allow = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.talk?.deny(false);
  });
};
// The server says no only to what is on its way.
const denyOne = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.talk?.deny(true);
    window.talk?.answer();
    window.talk?.deny(false);
  });
};
// Time goes by and the network comes back, and nothing more is asked for than what the server said no to.
const stayDenied = async (page: Page, asks: string[]): Promise<void> => {
  await expect.poll(async () => await asked(page)).toStrictEqual(asks);
  await page.clock.fastForward(600_000);
  await reconnect(page);
  await page.waitForTimeout(500);
  await expect(asked(page)).resolves.toStrictEqual(asks);
};
// The browser tells of no scroll, as when it told of it while the list was busy with something else.
const tellNoScrolls = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.addEventListener(
      "scroll",
      (event) => {
        event.stopImmediatePropagation();
      },
      true
    );
  });
};
// The page before comes for one movement of the hand, once, and what was on the screen stays there.
const bringsPage = async (
  page: Page,
  move: () => Promise<void>
): Promise<void> => {
  const { row } = await where(page);
  const down = async (): Promise<number> =>
    await page
      .locator(`.messages > [data-id="${row}"]`)
      .evaluate((el) => el.getBoundingClientRect().top);
  const top = await down();
  const before = await asked(page);
  await move();
  await expect
    .poll(async () => await asked(page))
    .toHaveLength((before?.length ?? 0) + 1);
  await expect.poll(async () => await listTop(page)).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expect(asked(page)).resolves.toStrictEqual([...(before ?? []), "page"]);
  expect(Math.abs((await down()) - top)).toBeLessThan(2);
};
// The server said no to the page before, and from here on time only goes by when told.
const deniedAndStill = async (page: Page): Promise<void> => {
  await openLost(page);
  await deny(page);
  await page.clock.fastForward(16_000);
  await stayDenied(page, ["refused", "denied", "denied"]);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
};
// What the simple screen writes where the conversation goes.
const says = async (page: Page): Promise<string | null> =>
  await page.locator(".lv-chat__body").textContent();
const composer = (page: Page) =>
  page.locator(".conversation .composer textarea, .lv-chat textarea");
// A message is looked for while an agent studies, with nothing of the conversation on the screen.
const lookFromStudy = async (page: Page): Promise<void> => {
  await page.clock.install();
  await refuse(page, true);
  await page.evaluate(() => {
    window.talk?.open("long", "long-30");
  });
  await expect.poll(async () => await refusals(page)).toBe(1);
};
// The same, in a group whose last page was all deleted.
const lookFromNothing = async (page: Page): Promise<void> => {
  await remove(
    page,
    Array.from({ length: 100 }, (_, n) => `long-${160 + n}`)
  );
  await page.waitForSelector(".group-start");
  await lookFromStudy(page);
};
const endStudy = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.talk?.endStudy();
  });
  await composer(page).waitFor();
};
const messagesOf = async (page: Page): Promise<string[]> => {
  const asks = await asked(page);
  return asks?.filter((ask) => ask !== "refused") ?? [];
};
// The ones asked for by name. The page before may come too: a message that was looked for is the first of the list, so the
// person is at its top. Whether it does goes by when the browser tells of the scroll that took them there.
const chosenOf = async (page: Page): Promise<string[]> => {
  const asks = await messagesOf(page);
  return asks.filter((ask) => ask !== "page");
};
// The browser tells of each scroll once what the list did meanwhile is over, as on a busy machine.
const tellScrollsLate = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    let late = false;
    window.addEventListener(
      "scroll",
      (event) => {
        const { target } = event;
        if (late || !target) {
          return;
        }
        event.stopImmediatePropagation();
        setTimeout(() => {
          late = true;
          target.dispatchEvent(new Event("scroll"));
          late = false;
        }, 50);
      },
      true
    );
  });
};

const threadAsks = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.talk?.threadAsks);
const openOldThread = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.talk?.thread("long-20", "old-reply-2");
  });
  await page.waitForSelector(".side-panel--thread");
};
const scrollUp = async (page: Page): Promise<void> => {
  await wheel(page, -1500);
  await expect
    .poll(async () => {
      const { end } = await where(page);
      return end;
    })
    .toBeGreaterThan(1000);
};
// What a person does while the message they came for is looked for.
const MEANWHILE = {
  scrolled: scrollUp,
  // A message of Raven's, with nothing typed here.
  sent: async (page: Page): Promise<void> => {
    await arrive(page, 261);
    await page.waitForSelector('.messages > [data-id="long-261"]');
  },
  typed: async (page: Page): Promise<void> => {
    await composer(page).pressSequentially("Hello");
  },
};
// The page opens again and the network loses its styles, without which the list has nothing to scroll. The messages before
// these are on their way.
const openBare = async (page: Page, message?: string): Promise<void> => {
  await open(page, "other");
  await page.route(
    "**/*.css",
    async (route) => {
      await route.abort();
    },
    { times: 1 }
  );
  await page.reload();
  await page.waitForFunction(() => window.talk !== undefined);
  await page.evaluate((to) => {
    window.talk?.hold();
    window.talk?.open("long", to);
  }, message);
  await page.waitForSelector(".messages > [data-id]");
};
// The messages before these are on their way.
const olderComing = async (page: Page): Promise<void> => {
  await page.waitForSelector(".messages__older", { state: "attached" });
};
// Its styles come, and in the same moment the messages before, or not yet.
const dress = async (page: Page, answered: boolean): Promise<void> => {
  await page.evaluate(async (both) => {
    const lost = document.querySelector<HTMLLinkElement>(
      'link[rel="stylesheet"]'
    );
    const file = await fetch(lost?.href ?? "");
    const style = document.createElement("style");
    style.textContent = await file.text();
    lost?.replaceWith(style);
    if (both) {
      window.talk?.answer();
    }
  }, answered);
};
const answer = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.talk?.answer();
  });
};
// Other styles come first, as those of a part of the app that has its own.
const dressOther = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ".messages > [data-id] { padding-bottom: 6px }";
    document.head.append(style);
  });
  await page.waitForTimeout(300);
};
// The next message comes, which this list may be too far from to draw, and what the page does with it is over.
const comesLater = async (page: Page): Promise<void> => {
  await arrive(page, 260);
  await found(page, "long-260");
  await page.waitForTimeout(500);
};
// How far a message is below the top of the list, or of the page's window while it is the page that scrolls.
const downTo = async (page: Page, id: string): Promise<number> =>
  await page.evaluate((row) => {
    const list = document.querySelector(".messages");
    const top = list
      ?.querySelector(`:scope > [data-id="${row}"]`)
      ?.getBoundingClientRect().top;
    const from = Math.max(0, list?.getBoundingClientRect().top ?? 0);
    return (top ?? Number.NaN) - from;
  }, id);
// The page goes to a message by itself, with no hand on it, and is where the list ends up while it is bare.
const pageTo = async (page: Page, id: string): Promise<void> => {
  await page.evaluate((row) => {
    document
      .querySelector(`.messages > [data-id="${row}"]`)
      ?.scrollIntoView({ block: "start" });
  }, id);
  await page.waitForTimeout(300);
};
// Someone scrolls what comes before the list, as the conversations on a phone, which its styles put out of the way. The
// list begins that far down the page. It returns where in the window that is once they scrolled: 1 is the foot of it.
const scrollBefore = async (page: Page, begins: number): Promise<number> => {
  const list = page.locator(".messages");
  await list.evaluate((messages, far) => {
    const above = document.createElement("div");
    above.className = "sr-only";
    document.body.prepend(above);
    window.scrollTo(0, 0);
    while (messages.getBoundingClientRect().top < far) {
      above.append(document.createElement("hr"));
    }
  }, begins);
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => await page.evaluate(() => scrollY)).toBe(300);
  await pageStopped(page);
  return await list.evaluate(
    (messages) => messages.getBoundingClientRect().top / innerHeight
  );
};
// The first message on the screen of a page that scrolls.
const firstOfPage = async (page: Page): Promise<string> =>
  await page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>(".messages > [data-id]")].find(
        (row) => row.getBoundingClientRect().bottom > 0
      )?.dataset.id ?? ""
  );
const pageStopped = async (page: Page): Promise<void> => {
  let last = Number.NaN;
  await expect
    .poll(
      async () => {
        const before = last;
        last = await page.evaluate(() => window.scrollY);
        return last === before;
      },
      { interval: 300 }
    )
    .toBe(true);
};
// A hand scrolls the list as soon as the page takes it anywhere, which it goes on doing for a few frames.
const scrollAsItComesBack = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const scroll = ({ target }: Event): void => {
      if (target instanceof Element && target.matches(".messages")) {
        window.removeEventListener("scroll", scroll, true);
        target.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, deltaY: -300 })
        );
        target.scrollBy(0, -300);
      }
    };
    window.addEventListener("scroll", scroll, true);
  });
};
// The ways there are to scroll a page whose list doesn't. A press on its scrollbar is one on the page itself; a browser
// with no window draws none.
const PAGE_HANDS = {
  // It rests before it lifts. A page let go of as it moves glides on, as far as each system likes.
  finger: async (page: Page, up: boolean): Promise<void> => {
    await HANDS.finger(page, up, true);
  },
  key: HANDS.key,
  scrollbar: async (page: Page): Promise<void> => {
    await page.evaluate(() => {
      document.documentElement.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true })
      );
      window.scrollBy(0, -300);
    });
  },
  wheel: HANDS.wheel,
};
const placeKept = async (page: Page): Promise<unknown> => {
  const places = await kept(page);
  const { [RAVEN]: mine } = places;
  return typeof mine === "object" && mine !== null && "chat/long" in mine
    ? mine["chat/long"]
    : undefined;
};
// What is in the list grows after the next scroll in it, and before the browser tells the app of that scroll.
const growAtScroll = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const grow = ({ target }: Event): void => {
      if (target instanceof Element && target.matches(".messages")) {
        window.removeEventListener("scroll", grow, true);
        const style = document.createElement("style");
        style.textContent =
          ".messages > [data-id] { margin-bottom: 40px !important }";
        document.head.append(style);
      }
    };
    window.addEventListener("scroll", grow, true);
  });
};
// The list has stopped: some browsers glide to where a key or a finger takes it.
const stopped = async (page: Page): Promise<void> => {
  let last = Number.NaN;
  await expect
    .poll(
      async () => {
        const before = last;
        last = await listTop(page);
        return last === before;
      },
      { interval: 300 }
    )
    .toBe(true);
};
// The next message comes, and what the page does with it is over.
const comesNext = async (page: Page): Promise<void> => {
  await arrive(page, 260);
  await page.waitForSelector('.messages > [data-id="long-260"]');
  await page.waitForTimeout(500);
};
const visit = async (
  search: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const context = await browser?.newContext({
    viewport: { height: 800, width: 1000 },
  });
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  // Less than the test has, for a page that doesn't get there to say what was being waited for.
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "conversation", async () => {
      await page.goto(`${FIXTURE_PAGE}?${search}`);
      await page.waitForFunction(() => window.talk !== undefined);
      await open(page, search.includes("studying") ? "other" : "long");
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context?.close();
  }
};

const compactRows = async (page: Page, height = 20): Promise<void> => {
  await page.addStyleTag({
    content: `.messages > [data-id] { flex: none !important; height: ${height}px !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; overflow: hidden }`,
  });
  await page.setViewportSize({ height: 1600, width: 1400 });
  await stopped(page);
};

describe.skipIf(!browser)("coming back to a conversation", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("reaches the preceding page in one jump and keeps the reader through concurrent arrivals", async () => {
    await visit("web", async (page) => {
      const rows = page.locator(".messages > [data-id]");
      await expect(rows.count()).resolves.toBe(16);
      await page.evaluate(() => {
        window.talk?.hold();
      });
      await expect(asked(page)).resolves.toStrictEqual([]);
      await scrollTo(page, 0);
      await expect
        .poll(async () => await rows.first().getAttribute("data-id"))
        .toBe("long-160");
      await olderComing(page);
      await expect(firstSeen(page)).resolves.toBe(160);
      await scrollTo(page, 350);
      await stopped(page);
      const reading = await where(page);
      const offset = await exactly(page);
      await arrive(page, 260);
      await found(page, "long-260");
      await answer(page);
      await found(page, "long-60");
      await stopped(page);
      await expect(asked(page)).resolves.toStrictEqual(["page"]);
      await expect(where(page)).resolves.toMatchObject({ row: reading.row });
      expect(Math.abs((await exactly(page)) - offset)).toBeLessThan(2);
      const ids = await rows.evaluateAll((items) =>
        items.map((item) =>
          Number(
            item instanceof HTMLElement ? item.dataset.id?.slice(5) : Number.NaN
          )
        )
      );
      expect(ids).toHaveLength(48);
      expect(ids[0]).toBeLessThan(160);
      expect(ids).toStrictEqual(ids.map((_, i) => (ids[0] ?? 0) + i));

      await page.locator(".messages__jump-btn").click();
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await inView(page, "long-260");
    });
  });

  it("keeps a short folded page anchored when a full page arrives above it", async () => {
    await visit(`web&quiet=${mostlyRuns(15)}`, async (page) => {
      await page.evaluate(() => {
        window.talk?.hold();
      });
      await scrollTo(page, 150);
      await olderComing(page);
      const reading = await where(page);
      const offset = await exactly(page);
      await answer(page);
      await found(page, "long-60");
      await stopped(page);
      await expect(where(page)).resolves.toMatchObject({ row: reading.row });
      expect(Math.abs((await exactly(page)) - offset)).toBeLessThan(2);
    });
  });

  it("skips a full window of hidden routing notes on a jump to the beginning", async () => {
    const notes = Array.from({ length: 48 }, (_, index) => index).join(",");
    await visit(`web&count=100&note=${notes}`, async (page) => {
      await scrollTo(page, 0);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ row: "long-48" });
      await inView(page, "long-48");
    });
  });

  it("fills a taller viewport while following the last message", async () => {
    await visit("web", async (page) => {
      await page.setViewportSize({ height: 2800, width: 1400 });
      await expect.poll(async () => await firstSeen(page)).toBeLessThan(244);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await inView(page, "long-259");
    });
  });

  it.each([
    ["list padding", ".messages", 990],
    ["the thread lead", ".side-panel .messages", 1200],
  ] as const)(
    "keeps the top spacer above the viewport despite %s",
    async (_, selector, height) => {
      await visit(
        selector === ".messages" ? "web" : "web&replies=90",
        async (page) => {
          await page.setViewportSize({ height: 1600, width: 1400 });
          await page.addStyleTag({
            content: `
            ${selector} { flex: none !important; box-sizing: border-box; height: ${height}px !important; max-height: ${height}px !important; padding: 24px 0 12px !important }
            ${selector} > [data-id] { height: 20px !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; overflow: hidden }
            .thread__lead { min-height: 400px }
          `,
          });
          if (selector.includes("side-panel")) {
            await page.evaluate(() => {
              window.talk?.thread("long-259");
            });
            await page.waitForSelector(".side-panel .messages > [data-id]");
          }
          const list = page.locator(selector);
          await expect
            .poll(async () => await list.locator(":scope > [data-id]").count())
            .toBeGreaterThan(48);
          const gap = async () =>
            await list.evaluate((element) => {
              const spacer = element.querySelector(":scope > .row-space");
              return spacer
                ? spacer.getBoundingClientRect().bottom -
                    element.getBoundingClientRect().top
                : 0;
            });
          await expect.poll(gap).toBeLessThanOrEqual(1);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0 });
          await readUpTo(
            page,
            selector === ".messages" ? "long-168" : "reply-5"
          );
        }
      );
    }
  );

  it("keeps a search target visible when the viewport is taller than the regular window", async () => {
    await visit("web", async (page) => {
      await open(page, "other");
      await compactRows(page);
      await page.evaluate(() => {
        window.talk?.open("long", "long-211");
      });
      await stopped(page);
      await expect(
        page.locator('.messages > [data-id="long-211"]').count()
      ).resolves.toBe(1);
      await inView(page, "long-211");
    });
  });

  it("requests the page when resizing removes scrolling without changing the first row", async () => {
    await visit("web&quiet=160,161,162,163,164,165,166,167", async (page) => {
      await compactRows(page, 25);
      await expect(asked(page)).resolves.toStrictEqual([]);
      await expect(page.locator(".messages > [data-id]").count()).resolves.toBe(
        93
      );
      await page.evaluate(() => {
        window.addEventListener(
          "scroll",
          (event) => {
            event.stopImmediatePropagation();
          },
          true
        );
      });
      await page.setViewportSize({ height: 2600, width: 1400 });
      await stopped(page);
      await expect(asked(page)).resolves.toStrictEqual(["page"]);
    });
  });

  it("keeps the visible rows filled above the end after a prepend and a resize", async () => {
    await visit("web", async (page) => {
      await compactRows(page);
      await page.evaluate(() => {
        window.talk?.hold();
      });
      await scrollTo(page, (await listTop(page)) - 450);
      await olderComing(page);
      await stopped(page);
      const reading = await where(page);
      await answer(page);
      await found(page, "long-60");
      const check = async (): Promise<void> => {
        await stopped(page);
        await expect(where(page)).resolves.toMatchObject({
          row: reading.row,
          offset: reading.offset,
        });
        const gap = await page.locator(".messages").evaluate((list) => {
          const last = list.querySelectorAll(":scope > [data-id]");
          const { bottom } = last.item(last.length - 1).getBoundingClientRect();
          return list.getBoundingClientRect().bottom - bottom;
        });
        expect(gap).toBeLessThan(30);
      };
      await check();
      await page.setViewportSize({ height: 1900, width: 1400 });
      await check();
    });
  });

  it("fills a viewport taller than the regular window and requests a page when all loaded rows fit", async () => {
    await visit("web", async (page) => {
      const rows = page.locator(".messages > [data-id]");
      await compactRows(page);
      await expect.poll(async () => await rows.count()).toBeGreaterThan(48);
      await expect(rows.count()).resolves.toBeLessThan(100);
      await expect(exactly(page)).resolves.toBeLessThan(30);
      await expect(asked(page)).resolves.toStrictEqual([]);
      await page.setViewportSize({ height: 2600, width: 1400 });
      await expect.poll(async () => await asked(page)).toStrictEqual(["page"]);
      await found(page, "long-60");
      await stopped(page);
      await expect(firstSeen(page)).resolves.toBeLessThan(160);
      await inView(page, "long-259");
      await page.setViewportSize({ height: 800, width: 1400 });
      await expect.poll(async () => await rows.count()).toBe(48);
      await inView(page, "long-259");
    });
  });

  it("keeps a recent arrival in view when the tail becomes a spacer", async () => {
    await visit("web", async (page) => {
      await readUpTo(page, "long-249");
      await stopped(page);
      await page.evaluate(() => {
        for (let n = 260; n < 272; n += 1) {
          window.talk?.arrive(n);
        }
      });
      await found(page, "long-271");
      await readUpTo(page, "long-262");
      await stopped(page);
      await arrive(page, 272);
      await found(page, "long-272");
      await stopped(page);
      await expect(where(page)).resolves.toMatchObject({
        offset: -10,
        row: "long-262",
      });
    });
  });

  it.each(["", "leve"])(
    "opens on the message after the one that was deleted, and stays there (%s)",
    async (mode) => {
      await visit(mode, async (page) => {
        await readUpTo(page, "long-235");
        await open(page, "other");
        await remove(page, ["long-235"]);
        await arrive(page, 260);
        await expect.poll(async () => await unread(page)).toBe(1);
        await open(page, "long");
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: 0, row: "long-236" });
        // Leve reads no further back; Completo asks for the message once, and nothing more.
        await expect(asked(page)).resolves.toStrictEqual(
          mode === "leve" ? [] : ["long-235"]
        );
        // What came meanwhile was read on opening, as always.
        await expect.poll(async () => await unread(page)).toBe(0);
        // From here the person goes on reading, and what comes now neither takes them to the end nor back.
        await readUpTo(page, "long-240");
        const { end } = await where(page);
        expect(end).toBeGreaterThan(1000);
        await arrive(page, 261);
        await expect
          .poll(async () => {
            const now = await where(page);
            return now.end;
          })
          .toBeGreaterThan(end);
        await expect(where(page)).resolves.toMatchObject({
          offset: -10,
          row: "long-240",
        });
        await expect(unread(page)).resolves.toBe(0);
        await expect(page.locator(".messages__jump-btn").count()).resolves.toBe(
          1
        );
      });
    }
  );

  it.each(["", ...TALKS])(
    "goes back to a message that is still there, on this page or on one before it (%s)",
    async (mode) => {
      await visit(mode, async (page) => {
        await readUpTo(page, "long-235");
        await open(page, "other");
        await open(page, "long");
        const same = { offset: -10, row: "long-235" };
        await expect.poll(async () => await where(page)).toMatchObject(same);
        await readUpTo(page, "long-130");
        await open(page, "other");
        await restart(page);
        await open(page, "long");
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: -10, row: "long-130" });
        const asks = await asked(page);
        expect(asks?.at(0)).toBe("long-130");
      });
    },
    180_000
  );

  it.each(TALKS)(
    "reads on to the first message, a page at a time, and stays where the person is (%s)",
    async (mode) => {
      await visit(mode, async (page) => {
        await readUpTo(page, "long-3");
        await expect(asked(page)).resolves.toStrictEqual(["page", "page"]);
        await page.waitForTimeout(500);
        await expect(where(page)).resolves.toMatchObject({
          offset: -10,
          row: "long-3",
        });
      });
    },
    180_000
  );

  // The whole page rises a few pixels as it opens (.main > * in styles.css), and the page before is asked for meanwhile.
  it("stays on the message when the page before comes after the screen has risen", async () => {
    await visit("web", async (page) => {
      await readUpTo(page, "long-130");
      await open(page, "other");
      await restart(page);
      await page.evaluate(() => {
        window.talk?.hold();
      });
      await open(page, "long");
      const rise = await page.evaluateHandle(() => {
        const rising = document
          .querySelector("#root > div")
          ?.animate([{ transform: "translateY(4px)" }, {}], 150);
        rising?.pause();
        return rising;
      });
      // The messages back to the place come, and then those before them are on their way.
      await expect
        .poll(
          async () =>
            await page.evaluate(() => {
              const answered = window.talk?.answer();
              window.talk?.hold();
              return answered;
            })
        )
        .toBe(1);
      const coming = page.locator(".messages__older");
      await coming.waitFor({ state: "attached" });
      await rise.evaluate((rising) => {
        rising?.finish();
      });
      await page.evaluate(() => {
        window.talk?.answer();
      });
      await page.locator('.messages > [data-id="long-120"]').waitFor({
        state: "attached",
      });
      await page.waitForTimeout(500);
      await expect(where(page)).resolves.toMatchObject({ row: "long-130" });
      // Each time the list is moved, the browser rounds how far it scrolled.
      const down = await exactly(page);
      expect(Math.abs(down + 10)).toBeLessThan(2);
    });
  });

  it("takes no answer for no message, and keeps the place for the next time", async () => {
    await visit("", async (page) => {
      await readUpTo(page, "long-130");
      await open(page, "other");
      await restart(page);
      await page.evaluate(() => {
        window.talk?.refuse(true);
      });
      await open(page, "long");
      await expect.poll(async () => await asked(page)).toContain("refused");
      await open(page, "other");
      await page.evaluate(() => {
        window.talk?.refuse(false);
      });
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ offset: -10, row: "long-130" });
    });
  });

  it("opens on the next message when the one deleted was pages back", async () => {
    await visit("", async (page) => {
      await readUpTo(page, "long-40");
      await open(page, "other");
      await remove(page, ["long-40"]);
      await restart(page);
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ offset: 0, row: "long-41" });
      const asks = await asked(page);
      expect(asks?.slice(0, 2)).toStrictEqual(["long-40", "long-41"]);
    });
  });

  it("opens at the end when the ones near it are gone too, without reading the whole conversation", async () => {
    await visit("count=460", async (page) => {
      await readUpTo(page, "long-40");
      await open(page, "other");
      await remove(page, ["long-40", "long-41"]);
      await restart(page);
      await open(page, "long");
      await expect
        .poll(async () => await asked(page))
        .toStrictEqual(["long-40", "long-41"]);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      // At the end as in any conversation: what comes is followed.
      await arrive(page, 460);
      await page.waitForSelector('.messages > [data-id="long-460"]');
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await expect(asked(page)).resolves.toHaveLength(2);
    });
  });

  it("opens at the end when the place is too far back, and keeps it until the person goes elsewhere", async () => {
    await visit("web&most=150", async (page) => {
      const place = { [RAVEN]: { "chat/long": { id: "long-5" } } };
      await readUpTo(page, "long-5");
      await open(page, "other");
      await restart(page);
      await arrive(page, 260);
      await expect.poll(async () => await unread(page)).toBe(1);
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await page.waitForSelector('.messages > [data-id="long-260"]');
      // Asked for once, and nothing came of it. What is new counts as read, as on any opening.
      await expect(asked(page)).resolves.toStrictEqual(["long-5"]);
      await expect(
        page.evaluate(() => window.talk?.has("long-5"))
      ).resolves.toBeFalsy();
      await expect.poll(async () => await unread(page)).toBe(0);
      // What comes is followed, and opening at the end is not having read up to there.
      await arrive(page, 261);
      await page.waitForSelector('.messages > [data-id="long-261"]');
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await open(page, "other");
      await expect(kept(page)).resolves.toMatchObject(place);
      await restart(page);
      await open(page, "long");
      await expect.poll(async () => await asked(page)).toHaveLength(1);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      // Further up, still page by page.
      await readUpTo(page, "long-140");
      await open(page, "other");
      await expect(kept(page)).resolves.toMatchObject({
        [RAVEN]: { "chat/long": { id: "long-140" } },
      });
    });
  });

  it.each([
    ["nothing", 0],
    ["little", 8],
  ])(
    "brings the page before when the place is too far back and the last one leaves %s to scroll",
    async (_, people) => {
      await visit(`web&most=150&quiet=${mostlyRuns(people)}`, async (page) => {
        await readUpTo(page, "long-5");
        await open(page, "other");
        await expect(kept(page)).resolves.toMatchObject(FAR);
        await restart(page);
        await page.evaluate(() => {
          window.talk?.hold();
        });
        await open(page, "long");
        const room = await page.evaluate(() => {
          const list = document.querySelector(".messages");
          return list ? list.scrollHeight - list.clientHeight : Number.NaN;
        });
        expect(room > 0).toBe(people > 0);
        expect(room).toBeLessThan(800);
        await page.evaluate(() => window.talk?.answer());
        await expect
          .poll(async () => await asked(page))
          .toStrictEqual(["long-5", "page"]);
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-159"))
          )
          .toBe(true);
        await page.waitForTimeout(500);
        await expect(where(page)).resolves.toMatchObject({ end: 0 });
        await open(page, "other");
        await expect(kept(page)).resolves.toMatchObject(FAR);
        // With that page here, the place is no longer too far.
        await open(page, "long");
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: -10, row: "long-5" });
        await open(page, "other");
        await restart(page);
        await open(page, "long");
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-159"))
          )
          .toBe(true);
        // Further up, still page by page.
        await readUpTo(page, "long-30");
        await open(page, "other");
        await expect(kept(page)).resolves.toMatchObject({
          [RAVEN]: { "chat/long": { id: "long-30" } },
        });
      });
    }
  );

  it("brings the page before also when a notice comes while a place too far back is looked for", async () => {
    await visit(`web&most=150&quiet=${mostlyRuns(0)}`, async (page) => {
      await readUpTo(page, "long-5");
      await open(page, "other");
      await restart(page);
      await page.evaluate(() => {
        window.talk?.hold();
      });
      await open(page, "long");
      await page.evaluate(() => {
        window.talk?.notice("long");
      });
      // The page before is wanted now, with the other request still on its way.
      await page.waitForSelector(".messages__older", { state: "attached" });
      await expect(page.evaluate(() => window.talk?.answer())).resolves.toBe(1);
      await expect
        .poll(async () => await asked(page))
        .toStrictEqual(["long-5", "page"]);
      await page.waitForSelector('.messages > [data-id="long-159"]');
    });
  });

  it("keeps the end for whoever went up from it and came back, when the place was too far back", async () => {
    await visit("web&most=150", async (page) => {
      await readUpTo(page, "long-5");
      await open(page, "other");
      await restart(page);
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await wheel(page, -600);
      await expect
        .poll(async () => {
          const { end } = await where(page);
          return end;
        })
        .toBeGreaterThan(300);
      await wheel(page, 2000);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await open(page, "other");
      await expect(kept(page)).resolves.not.toMatchObject({
        [RAVEN]: { "chat/long": {} },
      });
    });
  });

  it("passes over a note the conversation leaves out", async () => {
    await visit("note=236", async (page) => {
      await readUpTo(page, "long-235");
      await open(page, "other");
      await remove(page, ["long-235", "long-237"]);
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ offset: 0, row: "long-238" });
    });
  });

  it("opens at the end, and not on an empty screen, when what is near draws nothing", async () => {
    await visit("undrawn=237", async (page) => {
      await readUpTo(page, "long-235");
      await open(page, "other");
      await remove(page, ["long-235", "long-236"]);
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: 0 });
      await page.waitForSelector('.messages > [data-id="long-259"]');
    });
  });

  it("goes back to the line of a routine's runs, also when the run that named it is deleted", async () => {
    await visit("quiet=230,231,232", async (page) => {
      await readUpTo(page, "no-news:long-230");
      await open(page, "other");
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ offset: -10, row: "no-news:long-230" });
      await open(page, "other");
      await remove(page, ["long-230"]);
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ offset: 0, row: "no-news:long-231" });
    });
  });

  it("opens on what is here while the place is looked for, and never on an empty screen", async () => {
    await visit("", async (page) => {
      await readUpTo(page, "long-130");
      await open(page, "other");
      await restart(page);
      await refuse(page, true);
      await open(page, "long");
      await expect.poll(async () => await asked(page)).toContain("refused");
      // The latest 100 are here: the first of them is the nearest to it.
      const { end, row } = await where(page);
      expect({ row, some: end > 1000 }).toStrictEqual({
        row: "long-160",
        some: true,
      });
    });
  });

  it("takes who scrolls away from there for gone, and keeps where they went", async () => {
    await visit("", async (page) => {
      await readUpTo(page, "long-130");
      await open(page, "other");
      await restart(page);
      await refuse(page, true);
      await open(page, "long");
      await expect.poll(async () => await asked(page)).toContain("refused");
      await wheel(page, 2500);
      await expect
        .poll(async () => {
          const { row } = await where(page);
          return row;
        })
        .not.toBe("long-160");
      await readUpTo(page, "long-200");
      await open(page, "other");
      await refuse(page, false);
      await open(page, "long");
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ offset: -10, row: "long-200" });
    });
  });

  it("leaves who scrolled meanwhile where they are when the answer comes", async () => {
    await visit("", async (page) => {
      await readUpTo(page, "long-130");
      await open(page, "other");
      await restart(page);
      await page.evaluate(() => {
        window.talk?.hold();
      });
      await open(page, "long");
      await wheel(page, 2500);
      await expect
        .poll(async () => {
          const { row } = await where(page);
          return row;
        })
        .not.toBe("long-160");
      await readUpTo(page, "long-200");
      const answered = await page.evaluate(() => window.talk?.answer());
      expect(answered).toBeGreaterThan(0);
      await expect
        .poll(async () => {
          const asks = await asked(page);
          return asks?.length;
        })
        .toBeGreaterThan(0);
      // The older ones are here, above.
      await expect
        .poll(
          async () => await page.evaluate(() => window.talk?.has("long-130"))
        )
        .toBe(true);
      await page.waitForTimeout(500);
      await expect(where(page)).resolves.toMatchObject({
        offset: -10,
        row: "long-200",
      });
    });
  });

  describe("after what is further back had no answer", () => {
    const short = `web&quiet=${mostlyRuns(0)}`;
    const place = { offset: -10, row: "long-30" };

    it.each([
      ["nothing", 0],
      ["little", 8],
    ])(
      "asks again by itself, and opens where the person stopped, with %s to scroll",
      async (_, people) => {
        await visit(`web&quiet=${mostlyRuns(people)}`, async (page) => {
          await openLost(page);
          await refuse(page, false);
          await expect.poll(async () => await where(page)).toMatchObject(place);
          const asks = await asked(page);
          expect(asks?.find((ask) => ask !== "refused")).toBe("long-30");
        });
      },
      180_000
    );

    it("stops asking after a few times, whatever comes, until the connection is back", async () => {
      await visit(short, async (page) => {
        await openLost(page);
        await giveUp(page);
        await page.clock.fastForward(600_000);
        for (const n of [260, 262, 264]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one message after the other
          await arrive(page, n);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one message after the other
          await page.waitForSelector(`.messages > [data-id="long-${n}"]`);
        }
        await page.waitForTimeout(500);
        await expect(refusals(page)).resolves.toBe(6);
        // It comes back and drops again before the answer: as many times once more.
        await reconnect(page);
        await expect.poll(async () => await refusals(page)).toBe(7);
        await giveUp(page);
        await page.clock.fastForward(600_000);
        await page.waitForTimeout(500);
        await expect(refusals(page)).resolves.toBe(12);
        await refuse(page, false);
        await reconnect(page);
        await expect.poll(async () => await where(page)).toMatchObject(place);
      });
    }, 180_000);

    describe.each([
      // It asks as it touches the list, and what is left of its way moves the place with it.
      ["finger", /^long-[23]\d /u],
      ["key", /^long-30 -10$/u],
      ["wheel", /^long-30 -10$/u],
    ] as const)("with a %s", (hand, there) => {
      const move = HANDS[hand];

      it.each([
        ["with nothing to scroll", short],
        ["already at its top", "web"],
      ])(
        "asks again when the person tries to go up a list %s",
        async (__, search) => {
          await visit(search, async (page) => {
            await openLost(page);
            await giveUp(page);
            await refuse(page, false);
            await page.clock.fastForward(5000);
            await move(page, true);
            await expect
              .poll(async () => {
                const { offset, row } = await where(page);
                return `${row} ${offset}`;
              })
              .toMatch(there);
          });
        },
        180_000
      );

      it("doesn't ask for the place on the way down a list that scrolls, which leaves it", async () => {
        await visit("web", async (page) => {
          await openLost(page);
          await giveUp(page);
          await refuse(page, false);
          await page.clock.fastForward(5000);
          await expect(firstSeen(page)).resolves.toBe(160);
          const further = await goingDown(page);
          await move(page, false);
          await expect.poll(further).toBeGreaterThan(160);
          // A finger that leaves while it moves sends the list on, and where that ends is where the person leaves it: so
          // far down, maybe, that the list no longer has the first message of the last page.
          await stopped(page);
          const { end } = await where(page);
          expect(end).toBeGreaterThan(0);
          const first = await further();
          expect(first).toBeGreaterThan(160);
          const top = await topOf(page, `long-${first}`);
          await page.clock.fastForward(600_000);
          await page.waitForTimeout(500);
          await expect(asked(page)).resolves.not.toContain("long-30");
          await expect(topOf(page, `long-${first}`)).resolves.toBeCloseTo(
            top,
            -1
          );
        });
      }, 180_000);
    });

    it("doesn't ask for the place on the way up either, when the list is not at its top", async () => {
      await visit("web", async (page) => {
        await openLost(page);
        await giveUp(page);
        await refuse(page, false);
        await page.clock.fastForward(5000);
        const list = page.locator(".messages");
        // The list moves by itself too, and the place still waits.
        await list.evaluate((el) => {
          el.scrollTop = 2000;
        });
        await page.waitForTimeout(500);
        await wheel(page, -300);
        await expect
          .poll(async () => await list.evaluate((el) => el.scrollTop))
          .toBeLessThan(1900);
        await page.clock.fastForward(600_000);
        await page.waitForTimeout(500);
        await expect(asked(page)).resolves.not.toContain("long-30");
      });
    }, 180_000);

    it("asks again when the person presses on a list that has nothing to scroll", async () => {
      await visit(short, async (page) => {
        await openLost(page);
        await giveUp(page);
        await refuse(page, false);
        await page.clock.fastForward(5000);
        const { x, y } = await middle(page);
        await page.mouse.move(x, y);
        await page.mouse.down();
        await expect.poll(async () => await where(page)).toMatchObject(place);
      });
    }, 180_000);

    it("asks for the page before when the person goes on up at the top of a list with little to scroll", async () => {
      await visit(`web&quiet=${mostlyRuns(8)}`, async (page) => {
        await openLost(page);
        const scrolled = async (): Promise<number> =>
          await page.locator(".messages").evaluate((list) => list.scrollTop);
        await wheel(page, 5000);
        await expect.poll(scrolled).toBeGreaterThan(0);
        await page.waitForTimeout(500);
        await wheel(page, -5000);
        await expect.poll(scrolled).toBe(0);
        for (const _ of [1, 2, 3, 4, 5, 6]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one wait after the other
          await page.clock.fastForward(16_000);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one wait after the other
          await page.waitForTimeout(200);
        }
        await refuse(page, false);
        await page.clock.fastForward(5000);
        await page.waitForTimeout(500);
        await expect(asked(page)).resolves.not.toContain("page");
        await wheel(page, -100);
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-159"))
          )
          .toBe(true);
        await expect(asked(page)).resolves.not.toContain("long-30");
      });
    }, 180_000);

    it("still finds the message after the one deleted, for whoever turned the wheel meanwhile", async () => {
      await visit(short, async (page) => {
        await readUpTo(page, "long-30");
        await remove(page, ["long-30"]);
        await open(page, "other");
        await page.evaluate(() => {
          // As kept before it was deleted.
          localStorage.setItem(
            "popos.places./ raven.reading",
            JSON.stringify({
              "chat/long": { id: "long-30", next: "long-31", offset: -10 },
            })
          );
        });
        await page.clock.install();
        await restart(page);
        await refuse(page, true);
        await open(page, "long");
        await expect.poll(async () => await refusals(page)).toBe(1);
        await giveUp(page);
        await refuse(page, false);
        await page.clock.fastForward(5000);
        await wheel(page, -100);
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: 0, row: "long-31" });
      });
    }, 180_000);

    it("brings the page before, and stays at the end, for whoever came for a notice", async () => {
      await visit(short, async (page) => {
        await openLost(page);
        await giveUp(page);
        await page.evaluate(() => {
          window.talk?.notice("long");
        });
        await expect.poll(async () => await refusals(page)).toBe(7);
        await giveUp(page);
        // Nor for each message that comes, now that it is the page before that is missing.
        for (const n of [260, 262, 264]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one message after the other
          await arrive(page, n);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one message after the other
          await page.waitForSelector(`.messages > [data-id="long-${n}"]`);
        }
        await page.waitForTimeout(500);
        await expect(refusals(page)).resolves.toBe(12);
        await refuse(page, false);
        await reconnect(page);
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-159"))
          )
          .toBe(true);
        await page.waitForTimeout(500);
        await expect(where(page)).resolves.toMatchObject({ end: 0 });
        const asks = await asked(page);
        expect(asks?.filter((ask) => ask !== "refused")).toStrictEqual([
          "page",
        ]);
      });
    }, 180_000);

    it("brings the page before for whoever wrote meanwhile, and goes nowhere", async () => {
      await visit(short, async (page) => {
        await openLost(page);
        const field = page.locator(".composer textarea");
        await field.pressSequentially("Hello");
        await refuse(page, false);
        await reconnect(page);
        await page.clock.fastForward(20_000);
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-159"))
          )
          .toBe(true);
        await page.waitForTimeout(500);
        // With nothing under it, the line they saw is now at the end, and the page before above it.
        await expect(where(page)).resolves.toMatchObject({ end: 0 });
        await expect(field.inputValue()).resolves.toBe("Hello");
      });
    }, 180_000);

    it.each(["typed", "sent"])(
      "leaves whoever %s something meanwhile on what they were reading",
      async (how) => {
        await visit("web", async (page) => {
          await openLost(page);
          const top = await topOf(page);
          // Sent: a message of Raven's, with nothing typed here.
          await (how === "typed"
            ? page.locator(".composer textarea").pressSequentially("Hello")
            : arrive(page, 261));
          await page.waitForTimeout(500);
          await refuse(page, false);
          await reconnect(page);
          await page.clock.fastForward(20_000);
          await page.waitForTimeout(500);
          await expect(topOf(page)).resolves.toBeCloseTo(top, -1);
          await expect(asked(page)).resolves.not.toContain("long-30");
        });
      },
      180_000
    );

    it("asks for no more with a full screen than if nothing had been lost, and for nothing at the end", async () => {
      await visit("web", async (page) => {
        const quietly = async (): Promise<string[] | undefined> => {
          await expect.poll(async () => await where(page)).toMatchObject(place);
          await page.clock.fastForward(600_000);
          await reconnect(page);
          await page.waitForTimeout(500);
          return await asked(page);
        };
        await openLost(page);
        await refuse(page, false);
        await reconnect(page);
        const asks = await quietly();
        await open(page, "other");
        await restart(page);
        await open(page, "long");
        await expect(quietly()).resolves.toStrictEqual(asks?.slice(1));
        await page.locator(".messages__jump-btn").click();
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await open(page, "other");
        await restart(page);
        await open(page, "long");
        await reconnect(page);
        await wheel(page, -100);
        await page.clock.fastForward(600_000);
        await page.waitForTimeout(500);
        await expect(asked(page)).resolves.toStrictEqual([]);
      });
    }, 180_000);

    it("doesn't ask for a page again by itself when there is a screenful to scroll", async () => {
      await visit("web", async (page) => {
        await page.clock.install();
        await restart(page);
        await refuse(page, true);
        await open(page, "long");
        await readUpTo(page, "long-162");
        await expect.poll(async () => await refusals(page)).toBeGreaterThan(0);
        await page.waitForTimeout(500);
        const tries = await refusals(page);
        await page.clock.fastForward(600_000);
        await reconnect(page);
        await page.waitForTimeout(500);
        await expect(refusals(page)).resolves.toBe(tries);
        // The next scroll does.
        await refuse(page, false);
        await wheel(page, -100);
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-159"))
          )
          .toBe(true);
      });
    }, 180_000);

    it("asks for nothing more once the person goes to another conversation, and keeps the place", async () => {
      await visit(short, async (page) => {
        await openLost(page);
        await open(page, "other");
        await nothingMore(page);
        await expect(kept(page)).resolves.toMatchObject({
          [RAVEN]: { "chat/long": { id: "long-30" } },
        });
        // Nor does a reload in the middle of it lose the place.
        await open(page, "long");
        await expect.poll(async () => await refusals(page)).toBe(2);
        await restart(page);
        await expect.poll(async () => await where(page)).toMatchObject(place);
      });
    }, 180_000);

    it("asks for nothing more once the person loses the conversation, and drops the place", async () => {
      await visit(short, async (page) => {
        await openLost(page);
        await page.evaluate(() => {
          window.talk?.lose("long");
        });
        await expect
          .poll(async () => await page.evaluate(() => window.talk?.shown()))
          .not.toBe("long");
        await nothingMore(page);
        await expect(kept(page)).resolves.toStrictEqual({});
      });
    }, 180_000);
  });

  describe("on a server's page", () => {
    it.each(["web", "web&leve"])(
      "opens where the person stopped after a reload, and keeps none of the words (%s)",
      async (mode) => {
        await visit(mode, async (page) => {
          await readUpTo(page, "long-200");
          await restart(page);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ offset: -10, row: "long-200" });
          const places = await kept(page);
          expect(places).toMatchObject({
            [RAVEN]: {
              "chat/long": {
                at: new Date(2027, 2, 10, 11, 20).getTime(),
                id: "long-200",
                next: "long-201",
              },
            },
          });
          expect(JSON.stringify(places)).not.toContain("Message");
          // At the end there is no place to keep, and it opens at the end.
          await page.locator(".messages__jump-btn").click();
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0 });
          await restart(page);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0 });
          await expect(kept(page)).resolves.toStrictEqual({});
        });
      }
    );

    it("goes back to a message on a page still to come", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-40");
        await restart(page);
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: -10, row: "long-40" });
        const asks = await asked(page);
        expect(asks?.at(0)).toBe("long-40");
      });
    });

    it("keeps the place when a phone puts the page away", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await expect(kept(page)).resolves.toStrictEqual({});
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await expect(kept(page)).resolves.toMatchObject({
          [RAVEN]: { "chat/long": { id: "long-200" } },
        });
      });
    });

    it("opens at the end for another person on this browser, and drops the first one's places", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await untilTalk(
          page,
          async () => await page.goto(`${FIXTURE_PAGE}?web&you=fern`)
        );
        await open(page, "long");
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await expect(kept(page)).resolves.toStrictEqual({});
        await readUpTo(page, "long-210");
        await untilTalk(
          page,
          async () => await page.goto(`${FIXTURE_PAGE}?web`)
        );
        await open(page, "long");
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await expect(kept(page)).resolves.toStrictEqual({});
      });
    });

    it("keeps nothing once the device is signed out, not even on the way out", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await open(page, "other");
        await open(page, "long");
        await expect(kept(page)).resolves.toMatchObject({
          [RAVEN]: { "chat/long": { id: "long-200" } },
        });
        await page.evaluate(() => {
          window.dispatchEvent(new Event("tucano:signed-out"));
          window.dispatchEvent(new Event("pagehide"));
        });
        await page.waitForSelector(".messages", { state: "detached" });
        await expect(kept(page)).resolves.toStrictEqual({});
      });
    });

    it("keeps nothing of a conversation the person lost, open or not", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await open(page, "other");
        await open(page, "long");
        await expect(kept(page)).resolves.toMatchObject({
          [RAVEN]: { "chat/long": { id: "long-200" } },
        });
        await page.evaluate(() => {
          window.talk?.lose("long");
        });
        await expect
          .poll(async () => await page.evaluate(() => window.talk?.shown()))
          .not.toBe("long");
        await expect(kept(page)).resolves.toStrictEqual({});
      });
    });

    it("opens a notice on what came, whether the page was open or not", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await open(page, "other");
        await page.evaluate(() => {
          window.talk?.notice("long");
        });
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await readUpTo(page, "long-200");
        await page.goto("about:blank");
        await untilTalk(
          page,
          async () => await page.goto(`${FIXTURE_PAGE}?web#/c/long/latest`)
        );
        await page.waitForSelector(".messages > [data-id]");
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        // From here on it is an address as any other.
        await readUpTo(page, "long-210");
        expect(new URL(page.url()).hash).toBe("#/c/long");
        await restart(page);
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: -10, row: "long-210" });
      });
    });

    it("takes a conversation already on the screen to its end for a notice, also while its place is looked for", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await page.evaluate(() => {
          window.talk?.notice("other");
          window.talk?.notice("long");
        });
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await readUpTo(page, "long-200");
        await page.evaluate(() => {
          location.hash = "#/c/long/latest";
        });
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        expect(new URL(page.url()).hash).toBe("#/c/long");
        // What comes now is followed, as at the end of any conversation.
        await arrive(page, 260);
        await page.waitForSelector('.messages > [data-id="long-260"]');
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await readUpTo(page, "long-40");
        await open(page, "other");
        await restart(page);
        await page.evaluate(() => {
          window.talk?.hold();
        });
        await open(page, "long");
        await expect
          .poll(async () => {
            const { row } = await where(page);
            return row;
          })
          .toBe("long-160");
        await page.evaluate(() => {
          window.talk?.notice("long");
        });
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await page.evaluate(() => {
          window.talk?.answer();
        });
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-40"))
          )
          .toBe(true);
        await page.waitForTimeout(500);
        await expect(where(page)).resolves.toMatchObject({ end: 0 });
      });
    });

    // The list is kept on the place for some frames, while the rows above it take their real height.
    it.each(["a notice", "a key"])(
      "goes to the end for %s that comes as soon as the place is found",
      async (what) => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-200");
          await open(page, "other");
          await page.evaluate(async (came) => {
            window.talk?.open("long");
            await window.talk?.reach("long-200");
            if (came === "a notice") {
              window.talk?.notice("long");
              return;
            }
            // As the browser does for one: it says so, and then scrolls.
            const list = document.querySelector(".messages");
            list?.dispatchEvent(
              new KeyboardEvent("keydown", { bubbles: true, key: "End" })
            );
            list?.scrollTo(0, list.scrollHeight);
          }, what);
          await page.waitForTimeout(500);
          await expect(where(page)).resolves.toMatchObject({ end: 0 });
        });
      }
    );

    // The wait above, when the list doesn't go back: what it says is the only clue to what happened.
    it("says where the list was, and the place kept, when what is waited for never comes", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await open(page, "other");
        await open(page, "long");
        const waited = page.evaluate(async () => {
          await window.talk?.reach("long-999", 500);
        });
        await expect(waited).rejects.toThrow(
          /long-999 was not the first on the screen in 500 ms and \d+ frames\. The list was on: .*long-200 at -10, \d+ from the end\. Kept: \{.*"id":"long-200"/u
        );
      });
    });

    it("goes back in a thread too, and to its latest reply when the place is gone or a notice says so", async () => {
      await visit("web&replies=90", async (page) => {
        const openThread = async (): Promise<void> => {
          await page.evaluate(() => {
            window.talk?.thread("long-259");
          });
          await page.waitForSelector(".side-panel .messages > [data-id]");
        };
        await openThread();
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await readUpTo(page, "reply-30");
        await open(page, "other");
        await open(page, "long");
        await openThread();
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: -10, row: "reply-30" });
        await page.evaluate(() => {
          window.talk?.notice("long", "long-259");
        });
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await readUpTo(page, "reply-30");
        await open(page, "other");
        await remove(page, ["reply-30"]);
        await open(page, "long");
        await openThread();
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: 0, row: "reply-31" });
      });
    });

    it("stays where a search took the person, and doesn't go back later", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-130");
        await open(page, "other");
        await restart(page);
        await page.evaluate(() => {
          window.talk?.hold();
        });
        await open(page, "long");
        await page.evaluate(() => {
          window.talk?.open("long", "long-230");
        });
        await page.waitForSelector('.is-flash[data-id="long-230"]');
        await page.evaluate(() => {
          window.talk?.answer();
        });
        await expect
          .poll(
            async () => await page.evaluate(() => window.talk?.has("long-130"))
          )
          .toBe(true);
        await open(page, "long");
        await page.waitForTimeout(500);
        const { row } = await where(page);
        expect(Number(row?.slice(5))).toBeGreaterThan(220);
      });
    });

    it("opens on the message a link or a search leads to, and not where the person stopped", async () => {
      await visit("web", async (page) => {
        await readUpTo(page, "long-200");
        await open(page, "other");
        await page.evaluate(() => {
          window.talk?.open("long", "long-230");
        });
        await page.waitForSelector('.is-flash[data-id="long-230"]');
        await expect
          .poll(async () => {
            const { row } = await where(page);
            return Number(row?.slice(5));
          })
          .toBeGreaterThan(220);
      });
    });
  });

  // With one line on the screen, which leaves nothing to scroll. In the simple screen, only a talk
  // between people asks for the page before.
  describe("after the server said no to what is further back", () => {
    const short = `web&quiet=${mostlyRuns(0)}`;

    it("opens at the end, and still goes back to the place the next time", async () => {
      await visit(short, async (page) => {
        await openLost(page);
        await deny(page);
        await page.clock.fastForward(16_000);
        // The place, and then the page before.
        await stayDenied(page, ["refused", "denied", "denied"]);
        await expect(where(page)).resolves.toMatchObject({ end: 0 });
        await open(page, "other");
        await expect(kept(page)).resolves.toMatchObject({
          [RAVEN]: { "chat/long": { id: "long-30" } },
        });
        await allow(page);
        await open(page, "long");
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ offset: -10, row: "long-30" });
      });
    }, 180_000);

    it.each(["finger", "key", "wheel"] as const)(
      "asks for the page before when the person tries to go up with a %s, once each time",
      async (hand) => {
        await visit(short, async (page) => {
          await openLost(page);
          await deny(page);
          await page.clock.fastForward(16_000);
          await stayDenied(page, ["refused", "denied", "denied"]);
          await HANDS[hand](page, true);
          await stayDenied(page, ["refused", "denied", "denied", "denied"]);
          await allow(page);
          await HANDS[hand](page, true);
          await found(page, "long-159");
          await expect(messagesOf(page)).resolves.toStrictEqual([
            "denied",
            "denied",
            "denied",
            "page",
          ]);
        });
      },
      180_000
    );

    it.each(["finger", "key", "wheel"] as const)(
      "asks again at once for whoever tries again with a %s right after, once each time",
      async (hand) => {
        await visit(short, async (page) => {
          await deniedAndStill(page);
          for (const times of [3, 4]) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- one try after the other
            await HANDS[hand](page, true);
            // oxlint-disable-next-line eslint/no-await-in-loop -- as above
            await page.waitForTimeout(500);
            // oxlint-disable-next-line eslint/no-await-in-loop -- as above
            await expect(messagesOf(page)).resolves.toHaveLength(times);
            // oxlint-disable-next-line eslint/no-await-in-loop -- as above
            await page.clock.runFor(300);
          }
          await allow(page);
          await HANDS[hand](page, true);
          await found(page, "long-159");
          await expect(messagesOf(page)).resolves.toStrictEqual([
            "denied",
            "denied",
            "denied",
            "denied",
            "page",
          ]);
        });
      },
      180_000
    );

    it.each([
      ["a key held down", HELD.key],
      ["a wheel that goes on turning", HELD.wheel],
    ])(
      "asks once for %s, however many times it is told of",
      async (_, hold) => {
        await visit(short, async (page) => {
          await deniedAndStill(page);
          for (const __ of [1, 2, 3, 4, 5]) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
            await hold(page);
            // oxlint-disable-next-line eslint/no-await-in-loop -- as above
            await page.waitForTimeout(100);
            // oxlint-disable-next-line eslint/no-await-in-loop -- as above
            await page.clock.runFor(100);
          }
          await expect(messagesOf(page)).resolves.toHaveLength(3);
        });
      },
      180_000
    );

    it("asks once for a wheel that goes on turning, when the page hears late of one of its turns", async () => {
      await visit(short, async (page) => {
        await deniedAndStill(page);
        await HELD.wheel(page);
        await expect.poll(async () => await messagesOf(page)).toHaveLength(3);
        await page.clock.runFor(100);
        await tellWheelLate(page);
        await HELD.wheel(page);
        await page.clock.runFor(100);
        await page.waitForTimeout(1000);
        await expect(messagesOf(page)).resolves.toHaveLength(3);
      });
    }, 180_000);

    it("counts one lost answer once, for a wheel and its scroll told of before the page draws", async () => {
      await visit(short, async (page) => {
        await deniedAndStill(page);
        await allow(page);
        await refuse(page, true);
        await page.locator(".messages").evaluate((list) => {
          list.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
          list.dispatchEvent(new Event("scroll"));
        });
        await expect.poll(async () => await refusals(page)).toBe(2);
        await page.waitForTimeout(500);
        // The first wait, and not the second.
        await page.clock.runFor(1000);
        await expect.poll(async () => await refusals(page)).toBe(3);
      });
    }, 180_000);

    it.each(["finger", "key", "wheel"] as const)(
      "asks for the page before at the top of a list that scrolls, with a %s",
      async (hand) => {
        await visit("web", async (page) => {
          await open(page, "other");
          await restart(page);
          await deny(page);
          await open(page, "long");
          // The first rows come a few at a time, and then the server says no.
          await expect
            .poll(async () => {
              await page.locator(".messages").evaluate((list) => {
                list.scrollTop = 0;
              });
              await page.waitForTimeout(200);
              const asks = await messagesOf(page);
              return [await listTop(page), asks.length > 0];
            })
            .toStrictEqual([0, true]);
          await page.waitForTimeout(1500);
          await expect(listTop(page)).resolves.toBe(0);
          await allow(page);
          await bringsPage(page, async () => {
            await HANDS[hand](page, true);
          });
        });
      },
      180_000
    );

    it("asks for the page before, and not for the message, for whoever tries to go up from a message refused", async () => {
      await visit(short, async (page) => {
        await close(page);
        await deny(page);
        await lookFor(page, "long-40");
        await stayDenied(page, ["denied", "denied"]);
        await allow(page);
        await wheel(page, -300);
        await found(page, "long-159");
        await expect(asked(page)).resolves.toStrictEqual([
          "denied",
          "denied",
          "page",
        ]);
      });
    }, 180_000);

    it.each(["the place", "a message"])(
      "still brings the page before for whoever wrote while %s was on its way",
      async (what) => {
        await visit(short, async (page) => {
          await readUpTo(page, "long-30");
          await open(page, "other");
          await restart(page);
          await page.evaluate(() => {
            window.talk?.hold();
          });
          await (what === "the place"
            ? open(page, "long")
            : lookFor(page, "long-40"));
          await composer(page).pressSequentially("Hello");
          await page.waitForTimeout(500);
          await denyOne(page);
          await found(page, "long-159");
          await expect(asked(page)).resolves.toStrictEqual(["denied", "page"]);
        });
      },
      180_000
    );
  });

  // A message from before the last page, which a search or a link leads to.
  describe("opening on a message from further back", () => {
    describe.each(["web", "web&leve", ...TALKS])("on %s", (mode) => {
      it("asks for it, also for another one chosen there, and for none that is on the page", async () => {
        await visit(mode, async (page) => {
          await lookFor(page, "long-230");
          await comesTo(page, "long-230");
          await expect(asked(page)).resolves.toStrictEqual([]);
          await lookFor(page, "long-130");
          await comesTo(page, "long-130");
          await lookFor(page, "long-5");
          await comesTo(page, "long-5");
          await expect(chosenOf(page)).resolves.toStrictEqual([
            "long-130",
            "long-5",
          ]);
        });
      }, 180_000);

      it("comes to it by itself when the first request had no answer, from a link", async () => {
        await visit(mode, async (page) => {
          await lookLost(page);
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await comesTo(page, "long-30");
          await expect(chosenOf(page)).resolves.toStrictEqual(["long-30"]);
        });
      }, 180_000);

      it("comes to it by itself when the first request had no answer, from the search", async () => {
        await visit(mode, async (page) => {
          await close(page);
          await open(page, "other");
          await searchFor(page, "Message 30, line 0");
          await expect.poll(async () => await refusals(page)).toBe(1);
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await comesTo(page, "long-30");
          await expect(messagesOf(page)).resolves.toContain("long-30");
        });
      }, 180_000);

      it("stops asking after five more times, until the connection is back", async () => {
        await visit(mode, async (page) => {
          await lookLost(page);
          await giveUp(page);
          await page.clock.fastForward(600_000);
          await arrive(page, 260);
          await page.waitForSelector('.messages > [data-id="long-260"]');
          await page.waitForTimeout(500);
          await expect(refusals(page)).resolves.toBe(6);
          await refuse(page, false);
          await reconnect(page);
          await comesTo(page, "long-30");
          await expect(messagesOf(page)).resolves.toContain("long-30");
        });
      }, 180_000);

      it("asks again for a hand that moves nothing", async () => {
        await visit(`${mode}&quiet=${mostlyRuns(0)}`, async (page) => {
          await lookLost(page);
          await giveUp(page);
          await refuse(page, false);
          await page.clock.fastForward(5000);
          await wheel(page, -100);
          await comesTo(page, "long-30");
          await expect(messagesOf(page)).resolves.toContain("long-30");
        });
      }, 180_000);

      it.each(["scrolled", "typed", "sent"] as const)(
        "leaves whoever %s meanwhile where they are, and asks for no more",
        async (how) => {
          await visit(mode, async (page) => {
            await lookLost(page);
            await MEANWHILE[how](page);
            await page.waitForTimeout(500);
            const before = await where(page);
            await refuse(page, false);
            await reconnect(page);
            await page.clock.fastForward(600_000);
            await page.waitForTimeout(500);
            await expect(where(page)).resolves.toStrictEqual(before);
            await expect(messagesOf(page)).resolves.not.toContain("long-30");
            // Chosen again, it is looked for again.
            await lookFor(page, "long-30");
            await comesTo(page, "long-30");
          });
        },
        180_000
      );

      it("doesn't take away whoever scrolled while the answer was on its way, until they choose it again", async () => {
        await visit(mode, async (page) => {
          await open(page, "other");
          await restart(page);
          await page.evaluate(() => {
            window.talk?.hold();
          });
          await lookFor(page, "long-30");
          await scrollUp(page);
          await page.waitForTimeout(500);
          const { offset, row } = await where(page);
          await page.evaluate(() => {
            window.talk?.answer();
          });
          await found(page, "long-30");
          await page.waitForTimeout(500);
          await expect(where(page)).resolves.toMatchObject({ offset, row });
          await lookFor(page, "long-30");
          await comesTo(page, "long-30");
          await expect(messagesOf(page)).resolves.toContain("long-30");
        });
      }, 180_000);

      it("starts over for another message, and for the same one, however many times it asked before", async () => {
        await visit(mode, async (page) => {
          await lookLost(page);
          await giveUp(page);
          await lookFor(page, "long-30");
          await expect.poll(async () => await refusals(page)).toBe(7);
          await giveUp(page);
          await lookFor(page, "long-50");
          await expect.poll(async () => await refusals(page)).toBe(13);
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await comesTo(page, "long-50");
          await page.clock.fastForward(600_000);
          await page.waitForTimeout(500);
          await expect(chosenOf(page)).resolves.toStrictEqual(["long-50"]);
          await inView(page, "long-50");
        });
      }, 180_000);

      it("asks for nothing more once the person goes to another conversation", async () => {
        await visit(mode, async (page) => {
          await lookLost(page);
          await open(page, "other");
          await nothingMore(page);
          await expect(asked(page)).resolves.toStrictEqual(["refused"]);
        });
      }, 180_000);

      it("asks for nothing more once the person loses the conversation", async () => {
        await visit(mode, async (page) => {
          await lookLost(page);
          await page.evaluate(() => {
            window.talk?.lose("long");
          });
          await expect
            .poll(async () => await page.evaluate(() => window.talk?.shown()))
            .not.toBe("long");
          await nothingMore(page);
        });
      }, 180_000);

      it("asks for nothing more once the person opens the conversation without it", async () => {
        await visit(mode, async (page) => {
          await lookLost(page);
          await open(page, "long");
          await nothingMore(page);
          await expect(where(page)).resolves.toMatchObject({ end: 0 });
        });
      }, 180_000);

      it("stays at the end for whoever opened a notice meanwhile", async () => {
        await visit(mode, async (page) => {
          await lookLost(page);
          await page.evaluate(() => {
            location.hash = "#/c/long/latest";
          });
          await page.waitForTimeout(500);
          await nothingMore(page);
          await refuse(page, false);
          await expect(where(page)).resolves.toMatchObject({ end: 0 });
        });
      }, 180_000);

      it("takes a deleted message and a refusal for answers", async () => {
        await visit(mode, async (page) => {
          await remove(page, ["long-30"]);
          await close(page);
          await refuse(page, false);
          await lookFor(page, "long-30");
          await expect
            .poll(async () => await messagesOf(page))
            .toContain("long-30");
          await page.clock.fastForward(600_000);
          await reconnect(page);
          await page.waitForTimeout(500);
          const asks = await messagesOf(page);
          expect(asks.filter((ask) => ask === "long-30")).toHaveLength(1);
          await open(page, "other");
          await restart(page);
          await deny(page);
          await lookFor(page, "long-40");
          await expect.poll(async () => await asked(page)).toContain("denied");
          await page.clock.fastForward(600_000);
          await reconnect(page);
          await page.waitForTimeout(500);
          await expect(asked(page)).resolves.toStrictEqual(["denied"]);
        });
      }, 180_000);
    });

    // It is the first of the list, and nothing tells the page of the scroll that took the person there.
    it.each(["finger", "key", "wheel"] as const)(
      "brings the page before for whoever goes on up from it with a %s",
      async (hand) => {
        await visit("web", async (page) => {
          await open(page, "other");
          await restart(page);
          await tellNoScrolls(page);
          await lookFor(page, "long-50");
          await comesTo(page, "long-50");
          await page.waitForTimeout(500);
          await expect(asked(page)).resolves.toStrictEqual(["long-50"]);
          await expect(listTop(page)).resolves.toBe(0);
          await bringsPage(page, async () => {
            await HANDS[hand](page, true);
          });
        });
      },
      180_000
    );

    // The simple screen draws nothing of a study in the conversation, and there is no field to write in.
    describe("with an agent that is studying, and nothing of the conversation on the screen", () => {
      it("comes to it, also when the first request had no answer, and says nothing meanwhile", async () => {
        await visit("web&leve&studying", async (page) => {
          await lookFromStudy(page);
          await expect(says(page)).resolves.toBe("");
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await comesTo(page, "long-30");
          await expect(messagesOf(page)).resolves.toStrictEqual(["long-30"]);
        });
      }, 180_000);

      it.each(["wheel", "key", "finger"] as const)(
        "asks again for a hand on the empty screen (%s)",
        async (how) => {
          await visit("web&leve&studying", async (page) => {
            await lookFromStudy(page);
            await giveUp(page);
            await refuse(page, false);
            await page.clock.fastForward(5000);
            await HANDS[how](page, true);
            await comesTo(page, "long-30");
            await expect(messagesOf(page)).resolves.toStrictEqual(["long-30"]);
          });
        },
        180_000
      );

      it("comes to it also when the study ends meanwhile", async () => {
        await visit("web&leve&studying", async (page) => {
          await lookFromStudy(page);
          await endStudy(page);
          await expect(says(page)).resolves.toBe("");
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await comesTo(page, "long-30");
        });
      }, 180_000);

      it("doesn't take away whoever writes once the study ends", async () => {
        await visit("web&leve&studying", async (page) => {
          await page.evaluate(() => {
            window.talk?.hold();
            window.talk?.open("long", "long-30");
          });
          await endStudy(page);
          await composer(page).pressSequentially("Hello");
          await page.evaluate(() => {
            window.talk?.answer();
          });
          await found(page, "long-30");
          await page.waitForTimeout(500);
          await expect(page.locator(".is-flash").count()).resolves.toBe(0);
          await expect(where(page)).resolves.toMatchObject({ end: 0 });
        });
      }, 180_000);

      it("keeps the place where someone stopped, when they leave before the message comes", async () => {
        await visit("web&leve&studying", async (page) => {
          const places = { "chat/long": { id: "long-5", offset: -10 } };
          await page.evaluate(
            ([key, value]) => {
              localStorage.setItem(key, value);
            },
            [RAVEN, JSON.stringify(places)] as const
          );
          await lookFromStudy(page);
          await open(page, "other");
          await expect(kept(page)).resolves.toMatchObject({ [RAVEN]: places });
        });
      }, 180_000);

      it("says nothing of a message that was deleted, and asks for it only once", async () => {
        await visit("web&leve&studying&count=161", async (page) => {
          await remove(
            page,
            Array.from({ length: 160 }, (_, n) => `long-${n}`)
          );
          await page.evaluate(() => {
            window.talk?.open("long", "long-30");
          });
          await expect.poll(async () => await asked(page)).toHaveLength(1);
          await page.waitForTimeout(500);
          await expect(says(page)).resolves.toBe("");
          await expect(asked(page)).resolves.toStrictEqual(["long-30"]);
        });
      }, 180_000);
    });

    it.each(["web", ...TALKS])(
      "stays on it when the page before comes too, which is asked for once (%s)",
      async (mode) => {
        await visit(mode, async (page) => {
          await open(page, "other");
          await restart(page);
          await tellScrollsLate(page);
          await lookFor(page, "long-50");
          await comesTo(page, "long-50");
          const row = page.locator('.messages > [data-id="long-50"]');
          const before = await row.boundingBox();
          await found(page, "long-49");
          await page.waitForTimeout(500);
          const after = await row.boundingBox();
          expect(
            Math.abs((after?.y ?? Number.NaN) - (before?.y ?? Number.NaN))
          ).toBeLessThan(2);
          await expect(asked(page)).resolves.toStrictEqual(["long-50", "page"]);
        });
      },
      180_000
    );

    // Everything of the last page was deleted, and what is before it is not here yet.
    describe.each(TALKS)("with nothing on the page, on %s", (mode) => {
      it.each(["wheel", "key", "finger"] as const)(
        "says nothing while it looks for it, and asks again for a hand on the empty screen (%s)",
        async (how) => {
          await visit(mode, async (page) => {
            await lookFromNothing(page);
            await expect(says(page)).resolves.toBe("");
            await giveUp(page);
            await refuse(page, false);
            await page.clock.fastForward(5000);
            await HANDS[how](page, true);
            await comesTo(page, "long-30");
            await expect(messagesOf(page)).resolves.toContain("long-30");
          });
        },
        180_000
      );

      it("says how the conversation starts once the answer is that the message is gone", async () => {
        await visit(mode, async (page) => {
          await remove(page, ["long-30"]);
          await lookFromNothing(page);
          await remove(
            page,
            Array.from({ length: 160 }, (_, n) => `long-${n}`)
          );
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await page.waitForSelector(".group-start");
          await page.clock.fastForward(600_000);
          await page.waitForTimeout(500);
          await expect(messagesOf(page)).resolves.toStrictEqual(["long-30"]);
        });
      }, 180_000);
    });

    it.each(["web", ...TALKS])(
      "asks only for the message, and not for the place, when one is chosen while the place is looked for (%s)",
      async (mode) => {
        await visit(mode, async (page) => {
          await openLost(page);
          await lookFor(page, "long-50");
          await expect.poll(async () => await refusals(page)).toBe(2);
          await giveUp(page);
          await refuse(page, false);
          await reconnect(page);
          await comesTo(page, "long-50");
          await page.clock.fastForward(600_000);
          await page.waitForTimeout(500);
          await expect(chosenOf(page)).resolves.toStrictEqual(["long-50"]);
          await inView(page, "long-50");
        });
      },
      180_000
    );

    // The message it answers is looked for in the conversation, and brings its replies.
    it.each(TALKS)(
      "comes to an old reply found in the search, beside the conversation, also when the first request had no answer (%s)",
      async (mode) => {
        await visit(mode, async (page) => {
          // Wide enough for the replies to be beside the conversation, and not under it.
          await page.setViewportSize({ height: 800, width: 1280 });
          await close(page);
          await open(page, "long");
          await searchFor(page, "Old reply 2");
          await expect.poll(async () => await refusals(page)).toBe(1);
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await page.waitForSelector(
            '.lvt-replies .messages > .is-flash[data-id="old-reply-2"]'
          );
          await comesTo(page, "long-20");
          await expect(messagesOf(page)).resolves.toContain("long-20");
        });
      },
      180_000
    );

    // They would open under the conversation here, and take the page to them.
    describe.each(TALKS)(
      "on a reply whose message comes late, on %s",
      (mode) => {
        const replies = ".lvt-replies";

        it.each(["scrolled", "typed", "sent"] as const)(
          "leaves whoever %s meanwhile where they are, until they choose it again",
          async (how) => {
            await visit(mode, async (page) => {
              await page.evaluate(() => {
                window.talk?.hold();
              });
              await searchFor(page, "Old reply 2");
              await MEANWHILE[how](page);
              await page.waitForTimeout(500);
              const before = await page.locator(".messages").boundingBox();
              const { offset, row } = await where(page);
              await page.evaluate(() => {
                window.talk?.answer();
              });
              await found(page, "long-20");
              await page.waitForTimeout(500);
              await expect(page.locator(replies).count()).resolves.toBe(0);
              await expect(where(page)).resolves.toMatchObject({ offset, row });
              await expect(
                page.locator(".messages").boundingBox()
              ).resolves.toStrictEqual(before);
              await searchFor(page, "Old reply 2");
              await page.waitForSelector(
                `${replies} .is-flash[data-id="old-reply-2"]`
              );
            });
          },
          180_000
        );

        it("opens no replies for whoever chose another message meanwhile", async () => {
          await visit(mode, async (page) => {
            await page.evaluate(() => {
              window.talk?.hold();
            });
            await searchFor(page, "Old reply 2");
            await lookFor(page, "long-5");
            await page.evaluate(() => {
              window.talk?.answer();
            });
            await comesTo(page, "long-5");
            await found(page, "long-20");
            await page.waitForTimeout(500);
            await expect(page.locator(replies).count()).resolves.toBe(0);
          });
        }, 180_000);

        it("opens no replies for whoever scrolls up to it after the server said no", async () => {
          await visit(mode, async (page) => {
            await deny(page);
            await searchFor(page, "Old reply 2");
            await expect
              .poll(async () => await asked(page))
              .toContain("denied");
            await page.waitForTimeout(500);
            await allow(page);
            await readUpTo(page, "long-20");
            await expect(page.locator(replies).count()).resolves.toBe(0);
          });
        }, 180_000);

        it("keeps the replies that are open for whoever goes elsewhere", async () => {
          await visit(mode, async (page) => {
            await searchFor(page, "Old reply 2");
            await page.waitForSelector(replies);
            await page.evaluate(() => {
              window.talk?.hold();
            });
            await lookFor(page, "long-5");
            await composer(page).first().pressSequentially("Hello");
            await page.evaluate(() => {
              window.talk?.answer();
            });
            await found(page, "long-5");
            await page.waitForTimeout(500);
            await expect(page.locator(replies).count()).resolves.toBe(1);
          });
        }, 180_000);
      }
    );

    describe("in a thread", () => {
      it("comes to a reply whose thread had no answer, and doesn't say meanwhile that it is gone", async () => {
        await visit("web", async (page) => {
          await close(page);
          await open(page, "long");
          await openOldThread(page);
          await expect
            .poll(async () => await threadAsks(page))
            .toStrictEqual(["refused"]);
          await page.waitForTimeout(500);
          await expect(
            page.locator(".side-panel--thread .empty").count()
          ).resolves.toBe(0);
          await refuse(page, false);
          await page.clock.fastForward(1000);
          await page.waitForSelector(
            '.side-panel .messages > .is-flash[data-id="old-reply-2"]'
          );
          await expect(threadAsks(page)).resolves.toStrictEqual([
            "refused",
            "long-20",
          ]);
        });
      }, 180_000);

      it("asks as many times as for a message, and for nothing once it is closed", async () => {
        await visit("web", async (page) => {
          await close(page);
          await open(page, "long");
          await openOldThread(page);
          const times = async (): Promise<number> => {
            const asks = await threadAsks(page);
            return asks?.length ?? 0;
          };
          for (const n of [1, 2, 3, 4, 5, 6]) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- one wait after the other
            await expect.poll(times).toBe(n);
            // oxlint-disable-next-line eslint/no-await-in-loop -- one wait after the other
            await page.clock.fastForward(16_000);
          }
          await page.clock.fastForward(600_000);
          await page.waitForTimeout(500);
          await expect(times()).resolves.toBe(6);
          await reconnect(page);
          await expect.poll(times).toBe(7);
          await page.keyboard.press("Escape");
          await page.waitForSelector(".side-panel--thread", {
            state: "detached",
          });
          await page.clock.fastForward(600_000);
          await reconnect(page);
          await page.waitForTimeout(500);
          await expect(times()).resolves.toBe(7);
        });
      }, 180_000);

      it("says that it is gone when the answer is that there is none, and asks for it once", async () => {
        await visit("web", async (page) => {
          await remove(page, ["long-20", "old-reply-1", "old-reply-2"]);
          await close(page);
          await refuse(page, false);
          await open(page, "long");
          await openOldThread(page);
          await page.waitForSelector(".side-panel--thread .empty");
          await page.clock.fastForward(600_000);
          await reconnect(page);
          await page.waitForTimeout(500);
          await expect(threadAsks(page)).resolves.toStrictEqual(["long-20"]);
        });
      }, 180_000);
    });
  });

  describe("while what it is made of still comes", () => {
    const some = `web&quiet=${mostlyRuns(20)}`;

    it.each([some, `${some}&leve&team`])(
      "opens at its end when its styles were lost, and come with the messages before (%s)",
      async (mode) => {
        await visit(mode, async (page) => {
          await openBare(page);
          await olderComing(page);
          await dress(page, true);
          await found(page, "long-100");
          await page.waitForTimeout(500);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0 });
          await comesNext(page);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0 });
        });
      },
      180_000
    );

    it("stays at its end when what is in it grows before the browser tells of the scroll there", async () => {
      await visit("web", async (page) => {
        await open(page, "other");
        await growAtScroll(page);
        await open(page, "long");
        await page.waitForTimeout(500);
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await comesNext(page);
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
      });
    }, 180_000);

    it.each([
      ["wheel", HANDS.wheel],
      ["key", HANDS.key],
      ["finger", HANDS.finger],
      [
        "scrollbar",
        async (page: Page): Promise<void> => {
          await scrollTo(page, (await listTop(page)) - 400);
        },
      ],
    ])(
      "leaves whoever goes up from its end where they are, whatever grows and comes (%s)",
      async (_, goUp) => {
        await visit(some, async (page) => {
          await openBare(page);
          await olderComing(page);
          await dress(page, false);
          await page.waitForTimeout(500);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0 });
          await growAtScroll(page);
          await goUp(page, true);
          await expect
            .poll(async () => {
              const { end } = await where(page);
              return end;
            })
            .toBeGreaterThan(100);
          await stopped(page);
          const { offset, row } = await where(page);
          await page.evaluate(() => {
            window.talk?.answer();
          });
          await found(page, "long-100");
          await comesNext(page);
          await expect(where(page)).resolves.toMatchObject({ offset, row });
        });
      },
      180_000
    );

    it("leaves whoever came back to its end and goes up again where they are, also where the end was before", async () => {
      await visit("web", async (page) => {
        await page.waitForTimeout(500);
        const before = await listTop(page);
        await wheel(page, -300);
        await expect
          .poll(async () => await where(page))
          .not.toMatchObject({ end: 0 });
        await comesNext(page);
        await scrollTo(page, 1_000_000);
        await expect
          .poll(async () => await where(page))
          .toMatchObject({ end: 0 });
        await page.waitForTimeout(500);
        await scrollTo(page, before);
        await page.waitForTimeout(500);
        await expect(listTop(page)).resolves.toBe(before);
      });
    }, 180_000);

    describe("on a place to go back to, or a message", () => {
      const back = { offset: -10, row: "long-235" };

      it.each(["web", "web&leve&team", "web&leve&pair"])(
        "goes back to where they stopped once its styles come (%s)",
        async (mode) => {
          await visit(mode, async (page) => {
            await readUpTo(page, "long-235");
            await openBare(page);
            await dressOther(page);
            await dress(page, false);
            await comesLater(page);
            await expect(where(page)).resolves.toMatchObject(back);
          });
        },
        180_000
      );

      it.each([
        ["in the same moment", true],
        ["later", false],
      ])(
        "goes back near the top of what is here too, with the messages before coming %s",
        async (_, together) => {
          await visit("web", async (page) => {
            const near = { offset: -10, row: "long-170" };
            await readUpTo(page, "long-170");
            await openBare(page);
            await olderComing(page);
            await dress(page, together);
            await expect
              .poll(async () => await where(page))
              .toMatchObject(near);
            await answer(page);
            await found(page, "long-100");
            await comesLater(page);
            await expect(where(page)).resolves.toMatchObject(near);
          });
        },
        180_000
      );

      it("goes back to a place that was found further back before its styles came, whatever they write meanwhile", async () => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-30");
          await openBare(page);
          await answer(page);
          await found(page, "long-30");
          await composer(page).click();
          await composer(page).pressSequentially("Hello there");
          await pageTo(page, "long-45");
          await dress(page, false);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ offset: -10, row: "long-30" });
        });
      }, 180_000);

      it("goes back in a thread too", async () => {
        await visit("web&replies=90", async (page) => {
          const openThread = async (): Promise<void> => {
            await page.evaluate(() => {
              window.talk?.thread("long-259");
            });
            await page.waitForSelector(".side-panel .messages > [data-id]");
          };
          await openThread();
          await readUpTo(page, "reply-30");
          await openBare(page);
          await openThread();
          await dress(page, false);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ offset: -10, row: "reply-30" });
        });
      }, 180_000);

      it.each(["web", "web&leve&team"])(
        "comes to the message of a search or a link once its styles come, and flashes it then (%s)",
        async (mode) => {
          await visit(mode, async (page) => {
            await openBare(page, "long-170");
            await olderComing(page);
            // For longer than it flashes.
            await page.waitForTimeout(2000);
            // Before styles arrive the list is as tall as its contents, not the viewport.
            await expect(
              page.locator(".messages > [data-id]").count()
            ).resolves.toBe(48);
            await dress(page, true);
            await comesTo(page, "long-170");
            await found(page, "long-100");
            await page.waitForTimeout(300);
            const down = await downTo(page, "long-170");
            expect(down).toBeGreaterThan(100);
            await comesLater(page);
            await inView(page, "long-170");
            await expect(downTo(page, "long-170")).resolves.toBeCloseTo(
              down,
              -1
            );
          });
        },
        180_000
      );

      it("forgets a search result when they reopen the same conversation before its styles come", async () => {
        await visit("web", async (page) => {
          await openBare(page);
          await page.evaluate(() => {
            window.talk?.open("long", "long-225");
          });
          await comesTo(page, "long-225");
          await open(page, "long");
          await page.waitForFunction(
            () => !window.location.hash.includes("long-225")
          );
          await dress(page, false);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0 });
        });
      }, 180_000);

      it("comes to a message near the end, and to a reply of a thread", async () => {
        await visit("web&replies=90", async (page) => {
          await openBare(page, "long-257");
          await page.evaluate(() => {
            window.talk?.thread("long-259", "reply-20");
          });
          await page.waitForSelector(
            '.side-panel .messages > [data-id="reply-20"]'
          );
          // For longer than they flash.
          await page.waitForTimeout(2000);
          await dress(page, false);
          await comesTo(page, "long-257");
          await expect(downTo(page, "long-257")).resolves.toBeGreaterThan(100);
          await page.waitForSelector(
            '.side-panel .messages > .is-flash[data-id="reply-20"]'
          );
          await expect(where(page)).resolves.not.toMatchObject({
            row: "long-259",
          });
        });
      }, 180_000);

      it.each([
        ["wheel", PAGE_HANDS.wheel, undefined],
        ["key", PAGE_HANDS.key, undefined],
        ["finger", PAGE_HANDS.finger, undefined],
        ["scrollbar", PAGE_HANDS.scrollbar, undefined],
        ["wheel, for a message", PAGE_HANDS.wheel, "long-235"],
      ])(
        "leaves whoever scrolls before its styles come where they are (%s)",
        async (_, goUp, message) => {
          await visit("web", async (page) => {
            await readUpTo(page, "long-235");
            await openBare(page, message);
            await pageTo(page, "long-250");
            await goUp(page, true);
            await pageStopped(page);
            const row = await firstOfPage(page);
            const down = await downTo(page, row);
            expect(Number(row.slice(5))).toBeGreaterThan(240);
            expect(row).not.toBe("long-250");
            await dress(page, false);
            const stays = async (): Promise<void> => {
              await expect
                .poll(async () => Math.abs((await downTo(page, row)) - down))
                .toBeLessThan(3);
            };
            await stays();
            await comesLater(page);
            await stays();
          });
        },
        180_000
      );

      it.each([
        ["wheel", PAGE_HANDS.wheel],
        ["key", PAGE_HANDS.key],
        ["finger", PAGE_HANDS.finger],
      ])(
        "keeps where a %s left off even when the bare page scrolls by itself afterward",
        async (_, move) => {
          await visit("web", async (page) => {
            await readUpTo(page, "long-235");
            await openBare(page);
            await pageTo(page, "long-250");
            await move(page, true);
            await pageStopped(page);
            const row = await firstOfPage(page);
            const offset = await downTo(page, row);
            expect(row).not.toBe("long-250");
            await pageTo(page, "long-230");
            await expect(firstOfPage(page)).resolves.not.toBe(row);
            await dress(page, false);
            await expect
              .poll(async () => Math.abs((await downTo(page, row)) - offset))
              .toBeLessThan(3);
          });
        },
        180_000
      );

      it.each([
        ["the place", undefined, "long-180"],
        ["the message", "long-30", "long-240"],
      ])(
        "leaves whoever scrolls while %s is looked for where they are, also once it is found",
        async (_, message, from) => {
          await visit("web", async (page) => {
            if (message === undefined) {
              await readUpTo(page, "long-30");
            }
            await openBare(page, message);
            await pageTo(page, from);
            await PAGE_HANDS.wheel(page, true);
            await pageStopped(page);
            const row = await firstOfPage(page);
            const down = await downTo(page, row);
            expect(row).not.toBe(from);
            await dress(page, false);
            const stays = async (): Promise<void> => {
              await expect
                .poll(async () => Math.abs((await downTo(page, row)) - down))
                .toBeLessThan(3);
            };
            await stays();
            await answer(page);
            await found(page, "long-30");
            await page.waitForTimeout(500);
            await stays();
          });
        },
        180_000
      );

      it.each([
        [
          "the place",
          undefined,
          async (page: Page): Promise<void> => {
            await expect
              .poll(async () => await where(page))
              .toMatchObject({ offset: -10, row: "long-30" });
          },
        ],
        [
          "the message",
          "long-30",
          async (page: Page): Promise<void> => {
            await comesTo(page, "long-30");
          },
        ],
      ])(
        "still goes to %s for whoever scrolled only what is above the list",
        async (_, message, arrives) => {
          await visit("web", async (page) => {
            if (message === undefined) {
              await readUpTo(page, "long-30");
            }
            await openBare(page, message);
            await expect(scrollBefore(page, 2000)).resolves.toBeGreaterThan(1);
            await dress(page, false);
            await answer(page);
            await arrives(page);
            await expect(downTo(page, "long-30")).resolves.toBeLessThan(500);
          });
        },
        180_000
      );

      it("still goes back for whoever has only begun to see the list", async () => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-30");
          await openBare(page);
          const begins = await scrollBefore(page, 900);
          expect(begins).toBeGreaterThan(0.5);
          expect(begins).toBeLessThan(0.9);
          await dress(page, false);
          await answer(page);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ offset: -10, row: "long-30" });
        });
      }, 180_000);

      it("still goes back for whoever scrolled a thread below the list", async () => {
        await visit("web&replies=90", async (page) => {
          await readUpTo(page, "long-235");
          await openBare(page);
          await page.evaluate(() => {
            window.talk?.thread("long-259");
          });
          await page.waitForSelector(".side-panel .messages > [data-id]");
          await page.evaluate(() => {
            document
              .querySelector('.side-panel .messages > [data-id="reply-60"]')
              ?.scrollIntoView({ block: "start" });
          });
          await page.mouse.move(500, 400);
          await page.mouse.wheel(0, 300);
          await pageStopped(page);
          await dress(page, false);
          await expect
            .poll(async () => Math.round(await downTo(page, "long-235")))
            .toBe(-10);
        });
      }, 180_000);

      it("comes to a message chosen after the page was scrolled", async () => {
        await visit("web", async (page) => {
          await openBare(page);
          await pageTo(page, "long-250");
          await PAGE_HANDS.wheel(page, true);
          await pageStopped(page);
          await page.evaluate(() => {
            window.talk?.open("long", "long-200");
          });
          await page.waitForSelector('.messages > [data-id="long-200"]');
          await page.waitForTimeout(2000);
          await dress(page, false);
          await comesTo(page, "long-200");
          await expect(downTo(page, "long-200")).resolves.toBeGreaterThan(100);
        });
      }, 180_000);

      it("comes to a message chosen in place of where they stopped, also for whoever goes on to a reply of a thread", async () => {
        await visit("web&replies=90", async (page) => {
          await readUpTo(page, "long-235");
          await openBare(page);
          await page.evaluate(() => {
            window.talk?.open("long", "long-200");
          });
          await page.waitForSelector('.messages > [data-id="long-200"]');
          await page.waitForTimeout(2000);
          await page.evaluate(() => {
            window.talk?.thread("long-259", "reply-20");
            // The conversation is no longer open on that message.
            window.talk?.open("long");
          });
          await page.waitForSelector(
            '.side-panel .messages > [data-id="reply-20"]'
          );
          await dress(page, false);
          await comesTo(page, "long-200");
          await expect(downTo(page, "long-200")).resolves.toBeGreaterThan(100);
        });
      }, 180_000);

      it("leaves whoever reads a long message that opens a thread where they are", async () => {
        await visit("web&replies=90", async (page) => {
          await openBare(page);
          await page.evaluate(() => {
            window.talk?.thread("long-259");
          });
          await page.waitForSelector(".side-panel .messages > [data-id]");
          const opens = page.locator(".side-panel .thread__lead");
          await opens.evaluate((row) => {
            row.style.minHeight = "3000px";
            row.scrollIntoView({ block: "start" });
          });
          await page.mouse.move(500, 400);
          await page.mouse.wheel(0, 900);
          await pageStopped(page);
          const down = async (): Promise<number> =>
            await opens.evaluate((row) => {
              const list = row.parentElement?.getBoundingClientRect().top ?? 0;
              return row.getBoundingClientRect().top - Math.max(0, list);
            });
          const was = await down();
          expect(was).toBeLessThan(-500);
          await dress(page, false);
          await expect
            .poll(async () => Math.abs((await down()) - was))
            .toBeLessThan(3);
        });
      }, 180_000);

      it("leaves whoever goes to the end of the page at the end", async () => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-235");
          await openBare(page);
          await pageTo(page, "long-258");
          await PAGE_HANDS.wheel(page, false);
          await pageStopped(page);
          await dress(page, false);
          await comesNext(page);
          await expect(where(page)).resolves.toMatchObject({ end: 0 });
        });
      }, 180_000);

      it("lets go of the place for whoever scrolls right after its styles come", async () => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-235");
          await openBare(page);
          await scrollAsItComesBack(page);
          await dress(page, false);
          await page.waitForTimeout(500);
          await expect(downTo(page, "long-235")).resolves.toBeGreaterThan(200);
        });
      }, 180_000);

      it.each([
        ["with nothing touched", undefined, false],
        ["after scrolling the page", undefined, true],
        ["on a message", "long-200", false],
      ])(
        "keeps where they stopped for whoever leaves before its styles come (%s)",
        async (_, message, scrolls) => {
          await visit("web", async (page) => {
            await readUpTo(page, "long-235");
            await open(page, "other");
            const place = await placeKept(page);
            expect(place).toMatchObject({ id: "long-235" });
            await openBare(page, message);
            if (scrolls) {
              await pageTo(page, "long-250");
              await PAGE_HANDS.wheel(page, true);
              await pageStopped(page);
            }
            await open(page, "other");
            await expect(placeKept(page)).resolves.toStrictEqual(place);
            await openBare(page, message);
            await restart(page);
            await expect(placeKept(page)).resolves.toStrictEqual(place);
            await open(page, "long");
            await expect
              .poll(async () => await where(page))
              .toMatchObject(back);
          });
        },
        180_000
      );

      it("keeps where they stopped for whoever closes a page that was put away when its styles came", async () => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-235");
          await open(page, "other");
          const place = await placeKept(page);
          expect(place).toMatchObject({ id: "long-235" });
          // The browser tells such a page of no sizes.
          await page.addInitScript(() => {
            const { prototype } = ResizeObserver;
            const off: unknown = Reflect.get(prototype, "disconnect");
            Reflect.set(prototype, "observe", off);
          });
          await openBare(page);
          await page.evaluate(() => {
            window.talk?.open("long", "long-200");
          });
          await page.waitForSelector('.messages > [data-id="long-200"]');
          await dress(page, false);
          await restart(page);
          await expect(placeKept(page)).resolves.toStrictEqual(place);
        });
      }, 180_000);

      it("goes to its end when a notice says so before its styles come", async () => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-235");
          await openBare(page);
          await page.evaluate(() => {
            window.talk?.notice("long");
          });
          await arrive(page, 260);
          await found(page, "long-260");
          await dress(page, false);
          await page.waitForTimeout(500);
          await expect(where(page)).resolves.toMatchObject({ end: 0 });
        });
      }, 180_000);

      it("is done with a conversation that has nothing to scroll once its styles come", async () => {
        await visit("web", async (page) => {
          await readUpTo(page, "long-235");
          await open(page, "other");
          await remove(
            page,
            Array.from({ length: 260 }, (_, n) => `long-${n}`).filter(
              (id) => id !== "long-235" && id !== "long-236"
            )
          );
          await openBare(page);
          await dress(page, true);
          await expect
            .poll(async () => await where(page))
            .toMatchObject({ end: 0, row: "long-235" });
          await page.waitForTimeout(500);
          await open(page, "other");
          await expect(placeKept(page)).resolves.toBeUndefined();
        });
      }, 180_000);
    });
  });
});
