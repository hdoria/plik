import type { Page } from "playwright";

interface Load {
  errors: string[];
  lostFile: boolean;
}

// The network's own reasons. A file that was blocked, or that the page gave up
// as it went, isn't one that the network lost.
const LOST = /^net::ERR_(?:CONNECTION|INTERNET|NETWORK)_/u;

// The errors of a page, whenever asked. When the network loses a script, what
// runs without it fails, and the page loads again on its own. So the errors of
// a load are left out only when a script of that same load was seen lost and
// another load took its place, and never for what they say.
export const pageErrors = (page: Page): (() => string[]) => {
  const loads: Load[] = [{ errors: [], lostFile: false }];
  // Going to another #/address says the same as a load, without asking for the
  // page.
  let isComing = false;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      isComing = true;
    }
  });
  page.on("framenavigated", (frame) => {
    if (isComing && frame === page.mainFrame()) {
      isComing = false;
      loads.push({ errors: [], lostFile: false });
    }
  });
  page.on("requestfailed", (request) => {
    const load = loads.at(-1);
    if (
      load !== undefined &&
      request.resourceType() === "script" &&
      request.frame() === page.mainFrame() &&
      LOST.test(request.failure()?.errorText ?? "")
    ) {
      load.lostFile = true;
    }
  });
  page.on("pageerror", ({ message }) => {
    loads.at(-1)?.errors.push(message);
  });
  return () =>
    loads.flatMap(({ errors, lostFile }, i) =>
      lostFile && i < loads.length - 1 ? [] : errors
    );
};
