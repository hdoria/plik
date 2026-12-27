// A way out of a box (src/runner/out.ts) without its container: the same two
// sides, over a socket of this machine's.
import { once } from "node:events";
import { connect, createServer } from "node:net";
import type { Socket } from "node:net";

import type { Door } from "../../src/runner/door.ts";
import { Leading } from "../../src/runner/leading.ts";
import type { LeadingOptions } from "../../src/runner/leading.ts";
import { Out } from "../../src/runner/outs.ts";
import { LITTLE_WAITS } from "../../src/runner/protocol.ts";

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
  server.listen(0, "127.0.0.1");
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
      connect({ ...LITTLE_WAITS, allowHalfOpen: true, port: at.port }),
  };
}

// One that comes back as it was made, once its environment is over.
export async function wayOutFor(
  name: string,
  o: Omit<LeadingOptions, "leave"> = {}
): Promise<{ close: () => void; out: Out }> {
  const links = new Set<Socket>();
  const fresh = (): Leading => {
    const one: Leading = new Leading({
      ...o,
      leave: () => {
        if (leading === one) {
          leading = fresh();
          for (const link of links) {
            link.destroy();
          }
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
  return { close, out: new Out("code", name, door) };
}
