// Ends the way out of one box (docs/adr/0016), in a container of its own that
// has no network, no key and nothing from outside to read. The way out runs in
// this container's space of processes, so this program can end it, and it can't
// reach this one. Docker starts the way out again. A shell starts this program
// again, in place, since that space would go with the container.
//
// Only the runner's link shares the folder its socket is in.
import { chmodSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";

import { ended, upFor } from "./ending.ts";
import { isRecord, lineOf, readLine } from "./protocol.ts";

const SOCKET = "/link/end.sock";

const answer = async (link: Socket): Promise<void> => {
  // One that hangs up in the middle is not this program's end.
  link.on("error", () => {
    link.destroy();
  });
  try {
    const request = await readLine(link);
    const op = isRecord(request) ? request.op : undefined;
    if (op === "look" || (op === "end" && (await ended()))) {
      link.end(lineOf({ ok: true, upMs: upFor() }));
    } else {
      const error = op === "end" ? "timeout" : "invalid";
      link.end(lineOf({ error, ok: false }));
    }
  } catch {
    link.destroy();
  }
};

const server = createServer((link) => {
  void answer(link);
});
// The folder outlives this program while the link holds it.
rmSync(SOCKET, { force: true });
server.listen(SOCKET, () => {
  // Its folder gives it the link's group.
  chmodSync(SOCKET, 0o660);
});
