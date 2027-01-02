// A network that really changes under Chromium, on GitHub's Linux machine: an
// address more, as Docker makes when it starts something. Only for a proof.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import type { Page } from "playwright";

const sudo = (...args: string[]): void => {
  execFileSync("sudo", args, { stdio: "inherit" });
};
let made = 0;
const changes = (): void => {
  made += 1;
  const name = `pb${String(process.pid % 100_000)}n${String(made)}`;
  sudo("ip", "link", "add", name, "type", "dummy");
  sudo("ip", "link", "set", name, "up");
  sudo("ip", "addr", "add", `10.99.${String(made)}.1/24`, "dev", name);
};
const connecting = (how: "-A" | "-D", url: string): void => {
  const { port } = new URL(url);
  const rule = ["-p", "tcp", "--dport", port, "--syn", "-j", "DROP"];
  sudo("iptables", how, "OUTPUT", ...rule);
};

// What is asked for from now on waits for its connection until the network
// changes, as many times as said, with time between them to ask again.
export const losesNetwork = async (url: string, times = 1): Promise<void> => {
  connecting("-A", url);
  // Chromium lets go of the connections it has at hand, and makes no other.
  changes();
  await sleep(300);
  const drop = async (): Promise<void> => {
    for (let n = 0; n < times; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await sleep(n === 0 ? 600 : 1500);
      changes();
    }
    await sleep(50);
    connecting("-D", url);
  };
  void drop();
};

export const tellsLosses = (page: Page): void => {
  page.on("requestfailed", (request) => {
    const { pathname } = new URL(request.url());
    // oxlint-disable-next-line no-console -- read in the run
    console.log(`[probe] ${pathname} ${request.failure()?.errorText ?? ""}`);
  });
};

export const losesFile = async (page: Page, file: RegExp): Promise<void> => {
  tellsLosses(page);
  let left = 1;
  await page.route(file, async (route) => {
    if (left > 0) {
      left -= 1;
      await losesNetwork(route.request().url());
    }
    await route.continue();
  });
};
