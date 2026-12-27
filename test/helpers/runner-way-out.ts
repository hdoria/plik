// A way out of a box (src/runner/out.ts) without its container: the same two
// sides, over a socket of this machine's.
import { once } from "node:events";
import { connect, createServer } from "node:net";
import type { Socket } from "node:net";

import type { Door } from "../../src/runner/door.ts";
import { Leading } from "../../src/runner/leading.ts";
import type { LeadingOptions } from "../../src/runner/leading.ts";
import { Out } from "../../src/runner/outs.ts";
import {
  isRecord,
  lineOf,
  LITTLE_WAITS,
  readLine,
} from "../../src/runner/protocol.ts";

// Written out for each call: without it a call goes to "localhost", which is ::1
// first, and another program may answer there at the same port.
export const HERE = "127.0.0.1";

export interface Behind {
  close: () => void;
  door: Door;
}

// Whoever answers at a door.
export async function behindDoor(
  serve: (link: Socket) => void
): Promise<Behind> {
  const links = new Set<Socket>();
  const server = createServer(
    { ...LITTLE_WAITS, allowHalfOpen: true },
    (link) => {
      links.add(link);
      link.once("close", () => {
        links.delete(link);
      });
      link.on("error", () => {
        link.destroy();
      });
      serve(link);
    }
  );
  server.listen(0, HERE);
  await once(server, "listening");
  const at = server.address();
  if (at === null || typeof at === "string") {
    throw new Error("No port");
  }
  return {
    close: () => {
      server.close();
      for (const link of links) {
        link.destroy();
      }
    },
    door: () =>
      connect({
        ...LITTLE_WAITS,
        allowHalfOpen: true,
        host: HERE,
        port: at.port,
      }),
  };
}

// Long enough for Docker to start the next one at once.
const LONG_MS = 60_000;

// Whoever ends a way out (src/runner/ender.ts). end: does it, and says whether
// nothing is left. upMs: for how long the way out has been up.
export const behindEnder = async (
  end: () => boolean = () => true,
  upMs: () => unknown = () => LONG_MS
): Promise<Behind> =>
  await behindDoor((link) => {
    void (async () => {
      const said = await readLine(link).catch(() => null);
      const ok = isRecord(said) && (said.op === "look" || end());
      link.end(lineOf(ok ? { ok, upMs: upMs() } : { error: "timeout", ok }));
    })();
  });

// One that comes back as it was made, once its environment is over.
export async function wayOutFor(
  name: string,
  o: Omit<LeadingOptions, "leave"> = {}
): Promise<{ close: () => void; ender: Behind; out: Out }> {
  const links = new Set<Socket>();
  const renew = (): void => {
    leading = fresh();
    for (const link of links) {
      link.destroy();
    }
  };
  const fresh = (): Leading => {
    const one: Leading = new Leading({
      ...o,
      leave: () => {
        if (leading === one) {
          renew();
        }
      },
    });
    return one;
  };
  let leading = fresh();
  const { close, door } = await behindDoor((link) => {
    links.add(link);
    link.once("close", () => {
      links.delete(link);
    });
    void leading.serve(link);
  });
  const ender = await behindEnder(() => {
    renew();
    return true;
  });
  return {
    close: () => {
      close();
      ender.close();
    },
    ender,
    out: new Out("code", name, door, ender.door),
  };
}
