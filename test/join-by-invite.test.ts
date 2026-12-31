// How a browser proof brings someone in when the network changes on the way
// (joinByInvite in test/helpers/first-navigation.ts).
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import { joinByInvite } from "./helpers/first-navigation";

const HOME = "http://127.0.0.1:4000/";
const LINK = `${HOME}?invite=fixture`;

// What becomes of the form each time it is sent. "answer": the server took it,
// and the network lost the key; "page": only the page after it was lost.
type Sent = "answer" | "arrives" | "form" | "page" | "reset";

// A browser, and a server with an invite for one person.
const start = (...fates: Sent[]) => {
  const count = { people: 0, sent: 0 };
  let at = "about:blank";
  let key = false;
  let lost = "";
  // Whoever waits for a page.
  let ends: (() => void) | undefined;
  const send = (): void => {
    const fate = fates[count.sent];
    count.sent += 1;
    if (fate !== "form" && fate !== "reset") {
      count.people += 1;
      key = fate !== "answer";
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
    context: () => ({ cookies: () => (key ? [{ name: "tucano" }] : []) }),
    goto: (url: string) => {
      at = url;
      return { status: () => (url === LINK && count.people > 0 ? 410 : 200) };
    },
    locator: () => ({ click: send, fill: () => null }),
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
      await joinByInvite(fake as unknown as Page, LINK, "Bia Ficticia");
      return at;
    },
    count,
  };
};

describe("someone who comes in by an invite", () => {
  it("sends the form once when the app's page comes", async () => {
    const { comes, count } = start("arrives");
    await expect(comes()).resolves.toBe(HOME);
    expect(count).toStrictEqual({ people: 1, sent: 1 });
  });

  it("sends it once more when the network changed before the server had it", async () => {
    const { comes, count } = start("form", "arrives");
    await expect(comes()).resolves.toBe(HOME);
    expect(count).toStrictEqual({ people: 1, sent: 2 });
  });

  it("only opens the app when the server had let them in", async () => {
    const { comes, count } = start("page");
    await expect(comes()).resolves.toBe(HOME);
    expect(count).toStrictEqual({ people: 1, sent: 1 });
  });

  it("doesn't send a used invite again when their key was lost", async () => {
    const { comes, count } = start("answer");
    await expect(comes()).rejects.toThrow("nobody has the key it made");
    expect(count).toStrictEqual({ people: 1, sent: 1 });
  });

  it("never sends it a third time", async () => {
    const { comes, count } = start("form", "form", "arrives");
    await expect(comes()).rejects.toThrow(
      "page.waitForURL: net::ERR_NETWORK_CHANGED"
    );
    expect(count).toStrictEqual({ people: 0, sent: 2 });
  });

  it("fails at any other loss", async () => {
    const { comes, count } = start("reset", "arrives");
    await expect(comes()).rejects.toThrow("net::ERR_CONNECTION_RESET");
    expect(count).toStrictEqual({ people: 0, sent: 1 });
  });
});
