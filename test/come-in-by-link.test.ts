// How a browser proof brings someone in when the network changes on the way
// (joinByInvite and pairByLink in test/helpers/first-navigation.ts).
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import { joinByInvite, pairByLink } from "./helpers/first-navigation";

const HOME = "http://127.0.0.1:4000/";
const ways = [
  {
    by: "invite",
    comeIn: async (page: Page, link: string) => {
      await joinByInvite(page, link, "Bia Ficticia");
    },
    form: "./join",
  },
  { by: "code", comeIn: pairByLink, form: "./pair" },
];

// What becomes of the form each time it is sent. "answer": the server took it,
// and the network lost the key; "page": only the page after it was lost.
type Sent = "answer" | "arrives" | "form" | "page" | "reset";

// A browser, and a server with a link that works once.
const start = (
  { by, comeIn, form }: (typeof ways)[number],
  fates: Sent[],
  held?: string
) => {
  const link = `${HOME}?${by}=fixture`;
  const count = { keys: 0, sent: 0 };
  let at = "about:blank";
  let key = held;
  let lost = "";
  // Whoever waits for a page.
  let ends: (() => void) | undefined;
  const send = (): void => {
    const fate = fates[count.sent];
    count.sent += 1;
    if (fate !== "form" && fate !== "reset") {
      count.keys += 1;
      key = fate === "answer" ? key : "new";
    }
    if (fate === "arrives") {
      at = HOME;
    } else {
      at = "chrome-error://chromewebdata/";
      lost = `net::ERR_${fate === "reset" ? "CONNECTION_RESET" : "NETWORK_CHANGED"}`;
    }
    ends?.();
  };
  const fake = {
    context: () => ({
      cookies: () =>
        key === undefined ? [] : [{ name: "tucano", value: key }],
    }),
    goto: (url: string) => {
      at = url;
      return { status: () => (url === link && count.keys > 0 ? 410 : 200) };
    },
    locator: (selector: string) =>
      selector === `form[action="${form}"] button`
        ? { click: send }
        : { fill: () => null },
    // As Playwright's: a page that is lost ends the wait for any.
    waitForURL: async (url: string) => {
      if (at !== url) {
        await new Promise<void>((resolve) => {
          ends = resolve;
        });
      }
      if (at !== url) {
        throw new Error(`page.waitForURL: ${lost}\nCall log:`);
      }
    },
  };
  return {
    comes: async () => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- all of a page that is used
      await comeIn(fake as unknown as Page, link);
      return { at, key };
    },
    count,
  };
};

const IN = { at: HOME, key: "new" };

describe.each(ways)("someone who comes in by a link ($by)", (way) => {
  it("sends the form once when the app's page comes", async () => {
    const { comes, count } = start(way, ["arrives"]);
    await expect(comes()).resolves.toStrictEqual(IN);
    expect(count).toStrictEqual({ keys: 1, sent: 1 });
  });

  it("sends it once more when the network changed before the server had it", async () => {
    const { comes, count } = start(way, ["form", "arrives"]);
    await expect(comes()).resolves.toStrictEqual(IN);
    expect(count).toStrictEqual({ keys: 1, sent: 2 });
  });

  it("only opens the app when the server had let them in", async () => {
    const { comes, count } = start(way, ["page"]);
    await expect(comes()).resolves.toStrictEqual(IN);
    expect(count).toStrictEqual({ keys: 1, sent: 1 });
  });

  it("doesn't send a used link's form again when their key was lost", async () => {
    const { comes, count } = start(way, ["answer"]);
    await expect(comes()).rejects.toThrow(
      `the server had taken the ${way.by}: nobody has the key it made`
    );
    expect(count).toStrictEqual({ keys: 1, sent: 1 });
  });

  it("never sends it a third time", async () => {
    const { comes, count } = start(way, ["form", "form", "arrives"]);
    await expect(comes()).rejects.toThrow(
      "page.waitForURL: net::ERR_NETWORK_CHANGED"
    );
    expect(count).toStrictEqual({ keys: 0, sent: 2 });
  });

  it("fails at any other loss", async () => {
    const { comes, count } = start(way, ["reset", "arrives"]);
    await expect(comes()).rejects.toThrow("net::ERR_CONNECTION_RESET");
    expect(count).toStrictEqual({ keys: 0, sent: 1 });
  });

  it("doesn't take the key the browser had for the new one", async () => {
    const { comes, count } = start(way, ["form", "arrives"], "old");
    await expect(comes()).resolves.toStrictEqual(IN);
    expect(count).toStrictEqual({ keys: 1, sent: 2 });
  });

  it("knows the new key in a browser that had another", async () => {
    const { comes, count } = start(way, ["page"], "old");
    await expect(comes()).resolves.toStrictEqual(IN);
    expect(count).toStrictEqual({ keys: 1, sent: 1 });
  });
});
