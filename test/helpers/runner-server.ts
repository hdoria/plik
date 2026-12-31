// A server on this machine for a published link that runs in a container, with
// one runner and nobody signed in. What it takes to start the link so that it
// calls this one is in `env` and `files`.
import { once } from "node:events";
import { createServer } from "node:http";

import type { RunnerLine } from "../../src/core/runners/line.ts";
import { Runners } from "../../src/core/runners/runners.ts";
import { answerRunner } from "../../src/server/runner-door.ts";
import { RunnerLive } from "../../src/server/runner-live.ts";

export interface RunnerServer {
  close: () => void;
  env: Record<string, string>;
  // More for Compose to read: Docker on Linux has no name for this machine
  // until it is given one.
  files: readonly string[];
  line: RunnerLine;
}

export async function runnerServer(): Promise<RunnerServer> {
  const key = `popos-runner-${"a".repeat(43)}`;
  const runners = new Runners();
  const runnerOf = async (tried: string): Promise<string | undefined> =>
    await Promise.resolve(tried === key ? "runner" : undefined);
  const server = createServer((req, res) => {
    const at = new URL(req.url ?? "/", "http://x");
    void answerRunner({ runnerOf, runners }, req, res, at);
  });
  const live = new RunnerLive({ runnerOf, runners });
  server.on("upgrade", (req, socket, head) => {
    live.upgrade(req, socket, head);
  });
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
  const at = server.address();
  const port = typeof at === "object" ? at?.port : undefined;
  return {
    close: () => {
      runners.stop();
      server.closeAllConnections();
      server.close();
    },
    env: {
      POPOS_RUNNER_KEY: key,
      POPOS_SERVER_URL: `http://host.docker.internal:${port}`,
    },
    files:
      process.platform === "linux"
        ? ["--file", "test/fixtures/runner-host.yaml"]
        : [],
    line: runners.line("runner"),
  };
}
