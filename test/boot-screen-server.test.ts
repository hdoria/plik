// The server's own opening screen (src/shared/boot-screen.ts), before the app is
// there: the page's bridge (WEB in src/server/index.ts), as the server sends it,
// says past eight seconds that it's slower than usual. They count from the
// page's start, however long the bridge took to come. It is asked for in the
// page's head, so it always runs before the screen is there.
import { readFileSync } from "node:fs";
import path from "node:path";

import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCESS_SHIM, RELOAD_SHIM } from "../src/server/web-shim";
import { BOOT_SLOW_MS, bootScreen } from "../src/shared/boot-screen";

const SERVER = readFileSync(
  path.join(import.meta.dirname, "../src/server/index.ts"),
  "utf-8"
);
const OPENS = "const WEB = `";
const FROM = SERVER.indexOf(OPENS) + OPENS.length;
const BRIDGE = String(
  // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- reads the template as the server does
  new Function(
    "INSECURE_CONTEXT_SHIM",
    "ACCESS_SHIM",
    "RELOAD_SHIM",
    "version",
    "BOOT_SLOW_MS",
    "changeSpaceUrl",
    `return \`${SERVER.slice(FROM, SERVER.indexOf("\n`\n", FROM))}\``
  )("", ACCESS_SHIM, RELOAD_SHIM, "0.0.0", BOOT_SLOW_MS, "")
);

// Its line to the server, which says nothing here.
function EventSource() {
  return { addEventListener: vi.fn<() => void>() };
}
function MessageChannel() {
  return { port1: {}, port2: {} };
}

const SCREEN = bootScreen({ slow: "Slower than usual.", title: "Opening" });

// A page whose bridge ran this long after the page's start. The rest of the page
// is still to be read.
const bridgeAfter = (ms: number) => {
  const { document, Event: PageEvent } = parseHTML(
    "<!doctype html><html><head></head><body></body></html>"
  );
  Object.assign(document, { readyState: "loading" });
  vi.advanceTimersByTime(ms);
  const browser = {
    EventSource,
    MessageChannel,
    document,
    navigator: {},
    window: new EventTarget(),
  };
  // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- runs the page's own script, as the browser does
  new Function(...Object.keys(browser), BRIDGE)(...Object.values(browser));
  return {
    classes: () => document.querySelector(".boot-wait")?.className,
    document,
    // The page is read to its end, with the screen in it. The browser says so
    // before it runs the app. DOMContentLoaded only comes after the app ran, so
    // here it never does.
    isRead: () => {
      document.body.innerHTML = `<div id="root">${SCREEN}</div>`;
      Object.assign(document, { readyState: "interactive" });
      document.dispatchEvent(new PageEvent("readystatechange"));
    },
  };
};

describe("the server's opening screen past eight seconds", () => {
  // The page's own clock too, which starts here at zero.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([0, 5000])(
    "says so eight seconds after the page's start, with a bridge that took %i ms",
    (ms) => {
      const page = bridgeAfter(ms);
      page.isRead();
      const screen = page.document.querySelector(".boot-wait");
      vi.advanceTimersByTime(BOOT_SLOW_MS - ms - 1);
      expect(page.classes()).toBe("boot-wait");
      vi.advanceTimersByTime(1);
      expect(page.classes()).toBe("boot-wait is-slow");
      // The same one: a screen reader hears what changes in what it knows.
      expect(page.document.querySelector(".boot-wait")).toBe(screen);
    }
  );

  it.each([BOOT_SLOW_MS - 1, BOOT_SLOW_MS, 10_000])(
    "says so as soon as the screen is there, with a bridge that took %i ms",
    (ms) => {
      const page = bridgeAfter(ms);
      // Its time comes with the page still being read.
      vi.advanceTimersByTime(1);
      page.isRead();
      expect(page.classes()).toBe("boot-wait is-slow");
      vi.advanceTimersByTime(BOOT_SLOW_MS);
      expect(page.classes()).toBe("boot-wait is-slow");
    }
  );

  it("says nothing over the app that came in its place", () => {
    const page = bridgeAfter(5000);
    page.isRead();
    page.document.body.innerHTML = '<div id="root"><main>Chat</main></div>';
    const app = page.document.body.innerHTML;
    vi.advanceTimersByTime(BOOT_SLOW_MS);
    expect(page.document.body.innerHTML).toBe(app);
  });
});
