// The top of an agent's page needs a browser: where its buttons go is the stylesheets' alone. Without room beside the
// name, one of those that say what to do with it went alone to the line below. On a phone, the way back to the
// conversation with a long name took two lines, out of its button above and below.
import { existsSync, readFileSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser } from "playwright";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { AgentHero } from "../src/renderer/src/components/AgentHero";
import { L, LANGS, setLang } from "../src/shared/lang";
import type { Agent } from "../src/shared/types";
import { closeBrowser } from "./helpers/close-browser";

const css = ["styles", "desktop", "rail", "leve", "completo"]
  .map((name) =>
    readFileSync(
      new URL(`../src/renderer/src/${name}.css`, import.meta.url),
      "utf-8"
    )
  )
  .join("\n");

// Playwright's own Chromium, or the Chrome that a CI runner has. With neither, there is nothing to measure.
const launch = async (): Promise<Browser | undefined> => {
  const own = existsSync(chromium.executablePath());
  try {
    return await chromium.launch(own ? {} : { channel: "chrome" });
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({ hookTimeout: 30_000, testTimeout: 30_000 });

afterEach(() => {
  setLang("en");
});

afterAll(async () => {
  await closeBrowser(browser);
});

const nothing = (): void => {
  // Nothing is typed here.
};
const LIA: Agent = {
  archived: false,
  color: "rose",
  computer: false,
  effort: "low",
  grants: {},
  handle: "lia",
  id: "a1",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Lia",
  owner: "ana",
  role: "",
  used: 0,
};
const LONG: Agent = {
  ...LIA,
  handle: "customer-support-in-the-second-half",
  name: "Customer support in the second half",
  role: "Answers whoever writes and hands over what it can't settle",
};

// The same top at each width. Every letter is as wide as the next, so that the fonts of the machine decide nothing.
const page = (
  agent: Agent,
  labels: readonly string[],
  widths: readonly number[]
): string => `
  <!doctype html><html><style>${css}
  .btn { font-family: monospace }</style>
  ${renderToStaticMarkup(
    widths.map((width) => (
      <div key={width} style={{ width }}>
        <AgentHero
          action={labels.map((label) => (
            <button className="btn btn--primary" key={label} type="button">
              {label}
            </button>
          ))}
          agent={agent}
          badge={<span className="tag">In test</span>}
          edits
          handleError={null}
          isNew={false}
          look={null}
          onLeave={nothing}
          onType={nothing}
        />
      </div>
    ))
  )}</html>`;

// "row": side by side. "each": a line each, as wide as the other. "alone": one of them left behind.
const placed = async (screen: number, html: string): Promise<string[]> => {
  const view = await browser?.newPage({
    viewport: { height: 600, width: screen },
  });
  if (!view) {
    throw new Error("no browser");
  }
  await view.setContent(html);
  const found = await view.locator(".agent-hero").evaluateAll((heroes) =>
    heroes.map((hero) => {
      const [one, two] = [...hero.querySelectorAll(".btn")].map((b) =>
        b.getBoundingClientRect()
      );
      const edge = hero.getBoundingClientRect().right;
      if (!one || !two || Math.max(one.right, two.right) > edge) {
        return "cut";
      }
      if (one.top === two.top) {
        return "row";
      }
      return one.left === two.left && Math.abs(one.width - two.width) < 1
        ? "each"
        : "alone";
    })
  );
  await view.close();
  return found;
};

// The widths of the top of the page: on a computer, down to a narrow window with the side bar open, and on a phone.
const WIDE = [780, 740, 710, 690, 664, 640, 600, 560, 529, 480, 440, 400, 385];
const PHONE = [528, 480, 414, 398, 380, 358, 343, 328, 288];

describe.skipIf(!browser)("the buttons beside an agent's face", () => {
  it.each([
    ["short words", LIA, ["Release to the team", "Message"]],
    ["longer words", LIA, ["Liberar para a equipe", "Mensagem"]],
    ["a long name and role", LONG, ["Liberar para a equipe", "Mensagem"]],
  ])("go down together with %s", async (_, agent, labels) => {
    await expect(
      placed(1280, page(agent, labels, WIDE))
    ).resolves.toStrictEqual(WIDE.map(() => "row"));
    const phone = await placed(560, page(agent, labels, PHONE));
    expect(phone).toHaveLength(PHONE.length);
    expect(phone).not.toContain("alone");
    expect(phone).not.toContain("cut");
  });

  it("take a line each on a phone when the words are too long", async () => {
    const labels = ["Make it available to everyone", "Send a message"];
    await expect(
      placed(560, page(LIA, labels, [358, 328]))
    ).resolves.toStrictEqual(["each", "each"]);
  });

  it("leave no empty line on a phone when there is none", async () => {
    const view = await browser?.newPage({
      viewport: { height: 600, width: 560 },
    });
    await view?.setContent(page(LIA, [], [358]));
    const heights = await view
      ?.locator(".agent-hero__body")
      .evaluate((body) => {
        const before = body.getBoundingClientRect().height;
        body.querySelector(".agent-hero__actions")?.remove();
        return [before, body.getBoundingClientRect().height];
      });
    await view?.close();
    expect(heights?.[0]).toBeGreaterThan(0);
    expect(heights?.[0]).toBe(heights?.[1]);
  });
});

const ONE_WORD: Agent = {
  ...LIA,
  name: "Customersupportinthesecondhalfoftheyear",
};
const REASON =
  "Someone else saved this agent meanwhile. Open it again and see what changed there before you save it.";
// What may stand beside the way back, with the menu: how the save goes, or why there is none.
const beside = (): Record<string, ReactNode> => ({
  "a field to put right": (
    <span className="save-state is-warn" role="status">
      {L("ui.pages.notSaved")} {L("ui.pages.use2To32LowercaseLetters")}
    </span>
  ),
  "a long reason": (
    <span className="save-state is-error" role="alert">
      {REASON}
    </span>
  ),
  "a short reason": (
    <span className="save-state is-error" role="alert">
      {L("ui.pages.enterAName")}
    </span>
  ),
  nothing: null,
  saved: (
    <span className="save-state is-saved" role="status">
      ✓ {L("ui.pages.saved")}
    </span>
  ),
  saving: (
    <span className="save-state" role="status">
      {L("ui.pages.saving")}
    </span>
  ),
});
const wayBack = (name: string): string => L("ui.pages.chatWithName", { name });

interface Way {
  // Whether some of its words don't show.
  cut: boolean;
  // What is wrong with it, in words.
  faults: string[];
  // Where the menu is, and what stands before it.
  others: number[][];
  wide: number;
}

// The way back to each of the agents, beside each thing, at each width: by "agent, width, beside".
const waysBack = async (
  screen: number,
  agents: readonly Agent[],
  widths: readonly number[]
): Promise<{ named: number[]; ways: Record<string, Way> }> => {
  const view = await browser?.newPage({
    viewport: { height: 600, width: screen },
  });
  if (!view) {
    throw new Error("no browser");
  }
  const cases = agents.flatMap((agent) =>
    widths.flatMap((width) =>
      Object.entries(beside()).map(([what, saying]) => ({
        agent,
        key: `${agent.name}, ${width}, ${what}`,
        saying,
        width,
      }))
    )
  );
  await view.setContent(`<!doctype html><html><style>${css}</style>
    ${renderToStaticMarkup(
      cases.map(({ agent, key, saying, width }) => (
        <div data-case={key} key={key} style={{ width }}>
          <AgentHero
            agent={agent}
            back={{ label: wayBack(agent.name), onClick: nothing }}
            edits
            handleError={null}
            isNew={false}
            look={null}
            onLeave={nothing}
            onMore={nothing}
            onType={nothing}
            saying={saying}
          />
        </div>
      ))
    )}</html>`);
  const tops = view.locator("[data-case]");
  const itself = await tops.evaluateAll((all: HTMLElement[]) =>
    all.map((top) => {
      const button = top.querySelector(".agent-hero__back");
      const words =
        button &&
        document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode();
      const holds = words?.parentElement;
      if (!button || !words || !holds) {
        throw new Error("no way back");
      }
      const pill = button.getBoundingClientRect();
      const room = holds.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(words);
      const lines = [...range.getClientRects()];
      const style = getComputedStyle(holds);
      const cut = holds.scrollWidth > holds.clientWidth;
      const side = Number(
        getComputedStyle(button).paddingRight.replace("px", "")
      );
      const right = Math.max(...lines.map((line) => line.right));
      const faults: string[] = [];
      if (new Set(lines.map((line) => line.top)).size !== 1) {
        faults.push("more than a line");
      }
      if (lines.some((l) => l.top < pill.top || l.bottom > pill.bottom)) {
        faults.push("out of the button, above or below");
      }
      // What is past the end shows, unless who holds the words cuts them there.
      const end =
        style.overflowX === "hidden" ? Math.min(right, room.right) : right;
      if (end > pill.right - side + 0.5) {
        faults.push("over the end of the button");
      }
      if (
        cut &&
        (style.textOverflow !== "ellipsis" || style.display !== "block")
      ) {
        faults.push("cut with no …");
      }
      return { cut, faults, wide: pill.width };
    })
  );
  const around = await tops.evaluateAll((all: HTMLElement[]) =>
    all.map((top) => {
      top.scrollIntoView();
      const band = top.querySelector(".agent-hero__band");
      const button = top.querySelector(".agent-hero__back");
      const beyond = [
        ...top.querySelectorAll(".save-state, .agent-hero__more"),
      ];
      const [next] = beyond;
      if (!band || !button || !next) {
        throw new Error("no menu");
      }
      const at = band.getBoundingClientRect();
      const faults: string[] = [];
      if (
        button.getBoundingClientRect().right > next.getBoundingClientRect().left
      ) {
        faults.push("over what stands beside it");
      }
      // The ring of the keyboard is around the button.
      for (
        let up = button.parentElement;
        up && up !== band;
        up = up.parentElement
      ) {
        if (getComputedStyle(up).overflow !== "visible") {
          faults.push("its ring is cut");
        }
      }
      const others = beyond.map((other) => {
        const is = other.getBoundingClientRect();
        // Nothing of the page, as the face, is over the start of its lines.
        for (let y = is.top + 8; y < is.bottom - 7; y += 8) {
          if (!other.contains(document.elementFromPoint(is.left + 12, y))) {
            faults.push(`something covers ${other.className} at ${y - at.top}`);
          }
        }
        return [is.left - at.left, is.top - at.top, is.width, is.height];
      });
      return { faults, others };
    })
  );
  const ways = cases.map(({ key }, i): [string, Way] => {
    const { cut = false, faults = [], wide = 0 } = itself[i] ?? {};
    const { faults: more = [], others = [] } = around[i] ?? {};
    return [key, { cut, faults: [...faults, ...more], others, wide }];
  });
  // As a screen reader finds it: by all of its name.
  const named = await Promise.all(
    agents.map(
      async ({ name }) =>
        await view
          .getByRole("button", { exact: true, name: `‹ ${wayBack(name)}` })
          .count()
    )
  );
  await view.close();
  return { named, ways: Object.fromEntries(ways) };
};

describe.skipIf(!browser)(
  "the way back to the conversation with an agent",
  () => {
    // The top of the page on a phone of 390 and on one of 320.
    const PHONES = [358, 288];

    it.each(LANGS)(
      "stays in a line of its button on a phone, in %s",
      async (lang) => {
        setLang(lang);
        const agents = [LIA, LONG, ONE_WORD];
        const { named, ways } = await waysBack(390, agents, PHONES);
        const each = Object.keys(beside()).length * PHONES.length;
        expect(named).toStrictEqual(agents.map(() => each));
        expect(Object.keys(ways)).toHaveLength(each * agents.length);
        const faults = Object.entries(ways).flatMap(([key, way]) =>
          way.faults.map((fault) => `${key}: ${fault}`)
        );
        expect(faults).toStrictEqual([]);
        for (const width of PHONES) {
          expect(ways[`${LIA.name}, ${width}, nothing`]).toMatchObject({
            cut: false,
          });
          for (const [what, saying] of Object.entries(beside())) {
            const short = ways[`${LIA.name}, ${width}, ${what}`];
            const long = [LONG, ONE_WORD].map(
              ({ name }) => ways[`${name}, ${width}, ${what}`]
            );
            // The menu ends the line, at its corner.
            expect(short?.others).toHaveLength(saying === null ? 1 : 2);
            const [left = 0, , wide = 0] = short?.others.at(-1) ?? [];
            expect(left + wide).toBeCloseTo(width - 14);
            // The name moves nothing, and beside the longest reason there is still a button to press.
            expect(long.map((way) => way?.others)).toStrictEqual([
              short?.others,
              short?.others,
            ]);
            expect(
              Math.min(...long.map((way) => way?.wide ?? 0))
            ).toBeGreaterThan(70);
          }
        }
      }
    );

    it("leaves its room to the reason when there is none", async () => {
      const view = await browser?.newPage({
        viewport: { height: 600, width: 320 },
      });
      const left = [beside()["a long reason"], null].map((saying) =>
        renderToStaticMarkup(
          <div style={{ width: 288 }}>
            <AgentHero
              agent={LIA}
              edits
              handleError={null}
              isNew={false}
              look={null}
              onLeave={nothing}
              onMore={nothing}
              onType={nothing}
              saying={saying}
            />
          </div>
        )
      );
      await view?.setContent(
        `<!doctype html><html><style>${css}</style><body style="margin: 0">${left.join("")}</html>`
      );
      const [reason, ...menus] =
        (await view
          ?.locator(".save-state, .agent-hero__more")
          .evaluateAll((all) =>
            all.map((one) => {
              const { left: from, right } = one.getBoundingClientRect();
              return { from, right };
            })
          )) ?? [];
      await view?.close();
      // From the edge, past the gap of the line, and the menu at its corner with a reason and with nothing.
      expect(reason?.from).toBeCloseTo(14 + 8);
      expect(menus.map(({ right }) => right)).toStrictEqual([274, 274]);
    });

    it.each(LANGS)("shows all of it on a computer, in %s", async (lang) => {
      setLang(lang);
      const { ways } = await waysBack(1280, [LONG], [780]);
      for (const what of ["nothing", "saved", "a short reason"]) {
        expect(ways[`${LONG.name}, 780, ${what}`]).toMatchObject({
          cut: false,
          faults: [],
        });
      }
    });
  }
);

// Each reason the page gives for an agent that wasn't saved. It may take more lines, and then it is over the face.
const reasons = (): Record<string, ReactNode> => {
  const { "a field to put right": field, "a long reason": long } = beside();
  return {
    "a field to put right": field,
    "a long reason": long,
    "an agent that wasn't created": (
      <span className="field__error" role="alert">
        {REASON}
      </span>
    ),
  };
};

describe.skipIf(!browser)("why an agent wasn't saved, over its face", () => {
  // Each of them on a phone, with something else of the page laid over the whole top.
  const drawn = `<!doctype html><html><style>${css}</style>
    ${renderToStaticMarkup(
      Object.entries(reasons()).map(([what, saying]) => (
        <div
          data-case={what}
          key={what}
          style={{ position: "relative", width: 358 }}
        >
          <AgentHero
            agent={LIA}
            back={{ label: wayBack(LIA.name), onClick: nothing }}
            edits
            handleError={null}
            isNew={false}
            look={null}
            onLeave={nothing}
            onMore={nothing}
            onType={nothing}
            saying={saying}
          />
          <div data-over style={{ inset: 0, position: "absolute" }} />
        </div>
      ))
    )}</html>`;
  const REASONS = Object.keys(reasons());

  it("goes over nothing outside the top of the page", async () => {
    const view = await browser?.newPage({
      viewport: { height: 900, width: 390 },
    });
    await view?.setContent(drawn);
    const found = await view
      ?.locator("[data-case]")
      .evaluateAll((all: HTMLElement[]) =>
        all.map((one) => {
          one.scrollIntoView();
          const why = one.querySelector(".save-state, .field__error");
          const over = one.querySelector<HTMLElement>("[data-over]");
          if (!why || !over) {
            throw new Error("no reason");
          }
          const { bottom, left } = why.getBoundingClientRect();
          const covered =
            document.elementFromPoint(left + 12, bottom - 10) === over;
          over.remove();
          // With nothing laid over it, it is the reason that is there.
          const there = why.contains(
            document.elementFromPoint(left + 12, bottom - 10)
          );
          return { covered, there };
        })
      );
    await view?.close();
    expect(found).toStrictEqual(
      REASONS.map(() => ({ covered: true, there: true }))
    );
  });

  it.each(["light", "dark"] as const)(
    "lets nothing of the face through, in the %s",
    async (colorScheme) => {
      const view = await browser?.newPage({ colorScheme });
      await view?.setContent(drawn);
      const opaque = await view
        ?.locator(":is(.save-state, .field__error)")
        .evaluateAll((all) =>
          all.map((why) => {
            // Whatever the notation of the color, a canvas says how much of what is behind it shows. One it can't read
            // leaves it as it was, with nothing on it.
            const paper = document.createElement("canvas").getContext("2d");
            if (!paper) {
              throw new Error("no canvas");
            }
            paper.fillStyle = "transparent";
            paper.fillStyle = getComputedStyle(why).backgroundColor;
            paper.fillRect(0, 0, 1, 1);
            return paper.getImageData(0, 0, 1, 1).data[3] === 255;
          })
        );
      await view?.close();
      expect(opaque).toStrictEqual(REASONS.map(() => true));
    }
  );
});
