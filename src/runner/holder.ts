// What the program of any box is around what it does there (docs/adr/0016): it
// is root inside its own container, listens on a socket only the runner's link
// shares, serves one environment and then exits. Docker starts the container
// again with its folders empty, so nothing of one environment is left for the
// next.
import { chmodSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";

import { boxRequest, lineOf, readLine } from "./protocol.ts";
import type { BoxRefusal, BoxRequest } from "./protocol.ts";

const DOOR = "/link";
const SOCKET = `${DOOR}/box.sock`;
// Docker waits twice as long before each start, up to a minute, of a container
// that keeps ending sooner than ten seconds after it started.
const SHORTEST_S = 10;
// What was being done may still start something.
const AGAIN_MS = 100;

type Opening = Extract<BoxRequest, { op: "open" }>;
export type Asked = Exclude<BoxRequest, { op: "close" | "open" }>;
export type Refuse = (error: BoxRefusal) => void;

const contained = (): boolean => {
  try {
    return (
      process.ppid === 1 &&
      readFileSync("/proc/1/cmdline", "utf-8").startsWith("/sbin/docker-init")
    );
  } catch {
    return false;
  }
};

// -1 is every process there is but this one and the container's first: only a
// container may run this.
if (!contained()) {
  throw new Error("A box only runs in its own container");
}

export const endAll = (): void => {
  try {
    process.kill(-1, "SIGKILL");
  } catch {
    // None left.
  }
};

export interface Holding {
  // Of its own environment, which is open.
  answer: (request: Asked, link: Socket, refuse: Refuse) => Promise<void>;
  // How long one may last here.
  lifeMs: number;
  // Whether it may, once what it needs is there.
  opens: (request: Opening) => Promise<boolean>;
}

// Ends the environment, by whoever finds that it can't go on. Nothing runs and
// nobody gets in from here on, even while the exit waits.
export type Leave = () => void;

export function hold({ answer, lifeMs, opens }: Holding): Leave {
  // The one environment this box is for, from its first request to its exit.
  let environment: string | undefined;
  let leaving = false;
  const server = createServer({ allowHalfOpen: true });

  const leave = (): void => {
    if (leaving) {
      return;
    }
    leaving = true;
    endAll();
    setInterval(endAll, AGAIN_MS);
    server.close();
    const wait = Math.max(0, SHORTEST_S - process.uptime());
    setTimeout(() => process.exit(0), wait * 1000);
  };

  const open = async (
    request: Opening,
    link: Socket,
    refuse: Refuse
  ): Promise<void> => {
    if (environment !== undefined) {
      refuse("taken");
      return;
    }
    if (request.lifeMs > lifeMs) {
      refuse("invalid");
      return;
    }
    environment = request.env;
    setTimeout(leave, request.lifeMs);
    if (!(await opens(request))) {
      refuse("invalid");
      leave();
      return;
    }
    // The environment is whose this connection is. When it ends, by a link that
    // stopped or that gave up waiting, nobody is left to use or to close it.
    link.once("end", leave).once("close", leave);
    if (link.destroyed || link.readableEnded) {
      leave();
      return;
    }
    link.resume().write(lineOf({ ok: true }));
  };

  const take = async (request: BoxRequest, link: Socket): Promise<void> => {
    const refuse = (error: BoxRefusal): void => {
      // What it still sends is thrown away, or its end would never be seen.
      link.resume().end(lineOf({ error, ok: false }));
    };
    if (request.op === "open") {
      await open(request, link, refuse);
    } else if (request.env !== environment) {
      refuse("not-open");
    } else if (request.op === "close") {
      link.end(lineOf({ ok: true }));
      leave();
    } else {
      await answer(request, link, refuse);
    }
  };

  const serve = async (link: Socket): Promise<void> => {
    // One that hangs up in the middle is not this program's end.
    link.on("error", () => {
      link.destroy();
    });
    try {
      const request = boxRequest(await readLine(link));
      if (leaving) {
        link.destroy();
      } else if (request === undefined) {
        link.end(lineOf({ error: "invalid", ok: false }));
      } else {
        await take(request, link);
      }
    } catch {
      link.destroy();
    }
  };

  // The folder outlives the box while the link holds it.
  for (const name of readdirSync(DOOR)) {
    rmSync(`${DOOR}/${name}`, { force: true, recursive: true });
  }
  server.on("connection", (link) => {
    void serve(link);
  });
  server.listen(SOCKET, () => {
    // Its folder gives it the link's group.
    chmodSync(SOCKET, 0o660);
  });
  process.once("SIGTERM", () => process.exit(0));
  return leave;
}
