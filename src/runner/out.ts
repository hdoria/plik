// The way out of one box (docs/adr/0016): the program between what an agent's
// code says and the internet, in a container of its own. It is given no key, and
// shares nothing with a box or with the server. It listens on a socket only the
// runner's link shares.
//
// It serves one environment and then exits, and Docker starts it again. Unlike a
// box, nothing else in the container ends it: see "What this doesn't stop" in
// docs/agent-computers.md.
import { chmodSync, readdirSync, rmSync } from "node:fs";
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
// The folder outlives this program while the link holds it.
for (const name of readdirSync(DOOR)) {
  rmSync(`${DOOR}/${name}`, { force: true, recursive: true });
}
server.listen(SOCKET, () => {
  // Its folder gives it the link's group.
  chmodSync(SOCKET, 0o660);
});
process.once("SIGTERM", () => process.exit(0));
