// Computers linked to a server's runners on this machine: the HTTP door and the
// link are the real ones, each box is only an object (fake-box.ts), and its way
// out has no container of its own (runner-way-out.ts).
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import type { PostgresComputers } from "../../src/core/postgres/computers";
import type { Runners } from "../../src/core/runners/runners.ts";
import type { Out } from "../../src/runner/outs.ts";
import { serve } from "../../src/runner/serve.ts";
import type { ServeOptions } from "../../src/runner/serve.ts";
import { Store } from "../../src/runner/store.ts";
import { answerRunner } from "../../src/server/runner-door.ts";
import { RunnerLive } from "../../src/server/runner-live.ts";
import type { FakeBox } from "./fake-box";
import { wayOutFor } from "./runner-way-out.ts";

const quiet = (): void => undefined;

export interface Linked {
  // Whether its ways out answer. Set, all of them stop, or come back.
  isOut: boolean;
  stop: () => Promise<void>;
}

export interface RunnerDoor {
  close: () => Promise<void>;
  // The program on the other machine, with this key. network: whether its boxes
  // have a way out. times: shorter waits. disk: which machine it is, for the
  // files of its desktops. Unset, the key says.
  link: (
    key: string,
    boxes: FakeBox[],
    network?: boolean,
    times?: ServeOptions["times"],
    disk?: string
  ) => Linked;
}

// One that answers nobody while this says so.
const stoppable = (out: Out, linked: Pick<Linked, "isOut">): Out => {
  const isThere = out.isThere.bind(out);
  const isReady = out.isReady.bind(out);
  out.isThere = async () => !linked.isOut && (await isThere());
  out.isReady = async () => !linked.isOut && (await isReady());
  return out;
};

export async function runnerDoor(
  computers: PostgresComputers,
  runners: Runners,
  // Where the machines' disks are. Unset, none keeps files.
  disks?: string
): Promise<RunnerDoor> {
  const storeOf = (disk: string): Store | undefined => {
    if (disks === undefined) {
      return undefined;
    }
    const folder = path.join(disks, disk);
    mkdirSync(folder, { recursive: true });
    return new Store(folder, 0);
  };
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
    o: Pick<ServeOptions, "signal" | "store" | "times"> & {
      own: Pick<Linked, "isOut">;
      network: boolean;
    }
  ): Promise<void> => {
    const { network, own, signal, store, times } = o;
    const ways = await Promise.all(
      boxes.map(async ({ name }) => await wayOutFor(name))
    );
    const outs = network ? ways.map(({ out }) => stoppable(out, own)) : [];
    await serve({
      boxes,
      key,
      outs,
      refused: [],
      say: quiet,
      signal,
      store,
      url,
      ...(times === undefined ? {} : { times }),
    });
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
    link: (key, boxes, network = true, times?, disk = key) => {
      const stop = new AbortController();
      const own: Linked = {
        isOut: false,
        stop: async () => {
          stop.abort();
          await done;
        },
      };
      const done = linked(key, boxes, {
        network,
        own,
        signal: stop.signal,
        store: storeOf(disk),
        times,
      });
      links.push({ done, stop });
      return own;
    },
  };
}
