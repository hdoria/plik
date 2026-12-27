// The way out of one box (docs/adr/0016): the program between what an agent's
// code says and the internet, in a container of its own. It is given no key, and
// shares nothing with a box or with the server. It listens on a socket only the
// runner's link shares.
//
// It serves one environment and then exits, and Docker starts it again. The link
// doesn't count on that: what ends it for sure is ender.ts, from outside.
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

const server = createServer({ ...LITTLE_WAITS, allowHalfOpen: true });

const leading = new Leading({ leave: () => process.exit(0) });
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
