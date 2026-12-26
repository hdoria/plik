// The way out of one box (docs/adr/0016): the program between what an agent's
// code says and the internet, in a container of its own. It is given no key, and
// shares nothing with a box or with the server. It listens on a socket only the
// runner's link shares.
//
// It serves one environment and then exits, and Docker starts it again. Unlike a
// box, nothing else in the container ends it: see "What this doesn't stop" in
// docs/agent-computers.md.
import {
  chmodSync,
  lstatSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { createServer } from "node:net";

import { Leading } from "./leading.ts";
import { LITTLE_WAITS } from "./protocol.ts";

const DOOR = "/link";
const SOCKET = `${DOOR}/out.sock`;
// Docker waits twice as long before each start, up to a minute, of a container
// that keeps ending sooner than ten seconds after it started.
const SHORTEST_S = 10;

const server = createServer({ ...LITTLE_WAITS, allowHalfOpen: true });

const leave = (): void => {
  const wait = Math.max(0, SHORTEST_S - process.uptime());
  server.close();
  setTimeout(() => process.exit(0), wait * 1000);
};

const leading = new Leading({ leave });
server.on("connection", (link) => {
  void leading.serve(link);
});
// The folder outlives this program while the link holds it, and so does what
// was left there, under any name and with any mode.
const clear = (folder: Buffer): void => {
  for (const name of readdirSync(folder, { encoding: "buffer" })) {
    const at = Buffer.concat([folder, Buffer.from("/"), name]);
    if (lstatSync(at).isDirectory()) {
      chmodSync(at, 0o700);
      clear(at);
      rmdirSync(at);
    } else {
      unlinkSync(at);
    }
  }
};
clear(Buffer.from(DOOR));
server.listen(SOCKET, () => {
  // For the link, which only passes through the folder. Nobody else has it.
  chmodSync(SOCKET, 0o666);
});
process.once("SIGTERM", () => process.exit(0));
