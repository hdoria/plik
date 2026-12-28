// A box that something goes on in, for test/runner-docker.test.ts: what the
// link asks of it is answered as box.ts would, its check says that it is
// closed, and it takes live lines. It runs nothing.
//   echo   gives back what it gets
//   say    writes 4 MB and ends the line
//   pour   writes for as long as it is there, whether anybody reads or not
import { chmodSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";

import { boxRequest, lineOf, readLine } from "../../src/runner/protocol.ts";
import { CLOSED } from "../helpers/fake-box.ts";

const SOCKET = "/link/box.sock";
const PART = Buffer.alloc(64 * 1024, "popos");
const SAID = 4 * 1024 * 1024;
let environment: string | undefined;

const pour = (to: Socket): void => {
  while (!to.destroyed) {
    if (!to.write(PART)) {
      to.once("drain", () => {
        pour(to);
      });
      return;
    }
  }
};

async function answer(link: Socket): Promise<void> {
  const request = boxRequest(await readLine(link));
  if (request?.op === "open") {
    environment = request.env;
    link.once("close", () => {
      environment = undefined;
    });
    link.resume().write(lineOf({ ok: true }));
  } else if (request?.env !== environment) {
    link.end(lineOf({ error: "not-open", ok: false }));
  } else if (request?.op === "attach") {
    link.write(lineOf({ ok: true }));
    if (request.to === "pour") {
      pour(link.resume());
    } else if (request.to === "say") {
      link.resume().end(Buffer.alloc(SAID, "popos"));
    } else {
      link.pipe(link);
    }
  } else {
    const stdout = JSON.stringify(CLOSED);
    const ran = { code: 0, cut: false, stderr: "", stdout, timedOut: false };
    link.end(lineOf({ ok: true, ran }));
  }
}

rmSync(SOCKET, { force: true });
const server = createServer({ allowHalfOpen: true }, (link) => {
  link.on("error", () => {
    link.destroy();
  });
  link.once("end", () => {
    // Whoever pours has nobody to pour to.
    if (link.listenerCount("drain") > 0) {
      link.destroy();
    }
  });
  answer(link).catch(() => {
    link.destroy();
  });
});
server.listen(SOCKET, () => {
  chmodSync(SOCKET, 0o660);
});
process.once("SIGTERM", () => process.exit(0));
