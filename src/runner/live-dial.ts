// The link's end of a live line (live.ts): it dials the server, with its key,
// and joins what answers to a box's own connection. It reads none of it.
import type { Socket } from "node:net";

import { Live } from "./live.ts";

// Rejects when the server doesn't take the call, whatever the reason: a
// WebSocket never says it.
export async function dialLive(
  url: URL,
  headers: Record<string, string>,
  ms: number
): Promise<Live> {
  const at = new URL(url);
  at.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  // Node's own takes headers, which the browser's, whose type this is, doesn't.
  // It follows no redirect, so the key goes nowhere else.
  const wire: unknown = Reflect.construct(WebSocket, [at, { headers }]);
  if (!(wire instanceof WebSocket)) {
    throw new TypeError("Not a WebSocket");
  }
  wire.binaryType = "arraybuffer";
  const late = setTimeout(() => {
    wire.close();
  }, ms);
  try {
    // oxlint-disable-next-line promise/avoid-new -- a WebSocket has events, not promises
    return await new Promise<Live>((resolve, reject) => {
      wire.addEventListener("open", () => {
        // At once: what comes next is read by nobody else.
        resolve(new Live(wire));
      });
      wire.addEventListener("close", () => {
        reject(new Error("The server didn't take the line"));
      });
    });
  } finally {
    clearTimeout(late);
  }
}

// From here on the two are one line. When a side ends, the other does once what
// came before is through. When one breaks, so does the other.
export function join(live: Live, box: Socket): void {
  live.once("close", () => {
    if (live.readableEnded) {
      box.destroySoon();
    } else {
      box.destroy();
    }
  });
  box.on("error", () => {
    box.destroy();
  });
  const boxIsGone = (): void => {
    if (box.readableEnded) {
      // To see that the server heard it all. What it still says is lost.
      live.resume();
    } else {
      live.destroy();
    }
  };
  if (box.destroyed) {
    boxIsGone();
    return;
  }
  box.once("close", boxIsGone);
  live.pipe(box);
  box.pipe(live);
}
