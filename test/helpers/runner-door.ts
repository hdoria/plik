// Computers linked to a server's runners on this machine: the HTTP door and the
// link are the real ones, each box is only an object (fake-box.ts), and its way
// out has no container of its own (runner-way-out.ts).
import { createServer } from "node:http";

import type { PostgresComputers } from "../../src/core/postgres/computers";
import type { Runners } from "../../src/core/runners/runners.ts";
import { serve } from "../../src/runner/serve.ts";
import { answerRunner } from "../../src/server/runner-door.ts";
import { RunnerLive } from "../../src/server/runner-live.ts";
import type { FakeBox } from "./fake-box";
import { wayOutFor } from "./runner-way-out.ts";

const quiet = (): void => undefined;

export interface RunnerDoor {
  close: () => Promise<void>;
  // The program on the other machine, with this key. network: whether its boxes
  // have a way out.
  link: (key: string, boxes: FakeBox[], network?: boolean) => void;
}

export async function runnerDoor(
  computers: PostgresComputers,
  runners: Runners
): Promise<RunnerDoor> {
  const at = {
    runnerOf: async (key: string) => await computers.runnerOf(key),
    runners,
  };
  const door = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    answerRunner(at, req, res, url).catch(() => {
      res.writeHead(503).end();
    });
  });
  const live = new RunnerLive(at);
  door.on("upgrade", (req, socket, head) => {
    live.upgrade(req, socket, head);
  });
  // oxlint-disable-next-line promise/avoid-new -- listen has no promise
  await new Promise<void>((resolve) => {
    door.listen(0, "127.0.0.1", resolve);
  });
  const address = door.address();
  if (address === null || typeof address === "string") {
    throw new Error("The door has no port");
  }
  const url = new URL(`http://127.0.0.1:${address.port}/`);
  const links: { done: Promise<void>; stop: AbortController }[] = [];
  const linked = async (
    key: string,
    boxes: FakeBox[],
    network: boolean,
    signal: AbortSignal
  ): Promise<void> => {
    const ways = await Promise.all(
      boxes.map(async ({ name }) => await wayOutFor(name))
    );
    const outs = network ? ways.map(({ out }) => out) : [];
    await serve({ boxes, key, outs, refused: [], say: quiet, signal, url });
    for (const { close } of ways) {
      close();
    }
  };
  return {
    close: async () => {
      for (const { stop } of links) {
        stop.abort();
      }
      await Promise.all(
        links.map(async ({ done }) => {
          await done;
        })
      );
      runners.stop();
      door.closeAllConnections();
      door.close();
    },
    link: (key, boxes, network = true) => {
      const stop = new AbortController();
      const done = linked(key, boxes, network, stop.signal);
      links.push({ done, stop });
    },
  };
}
