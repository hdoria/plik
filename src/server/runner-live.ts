// Where a runner's link calls with a live line (src/runner/live.ts,
// docs/adr/0021): a WebSocket at /runner/live, for a job this server gave to
// that very link, once. Everything is checked before the connection becomes
// one. As at the rest of the runner's door, nothing said here goes to a log.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocketServer } from "ws";

import type { RunnerLine } from "../core/runners/line.ts";
import { Live, LIVE } from "../runner/live.ts";
import type { LiveTimes } from "../runner/live.ts";
import { BOX_LIMITS } from "../runner/protocol.ts";
import { isWireId, RUNNER_KEY, WIRE } from "../runner/wire.ts";
import type { RunnerDoor } from "./runner-door.ts";

const PATH = "/runner/live";
// It listens nowhere, and only shakes hands. What passes is mostly images, which
// don't get any smaller.
const SHAKES = {
  clientTracking: false,
  // What was written before an end may take long to get there, and this counts
  // from the end. The line itself notices when nobody is there (live.ts), and
  // is cut with its environment. The types don't know it yet.
  closeTimeout: BOX_LIMITS.lifeMs,
  maxPayload: LIVE.chunk,
  noServer: true,
  perMessageDeflate: false,
};
// To look up a key, before anybody is known.
const OPENING = 200;

const WORDS = {
  400: "Bad Request",
  401: "Unauthorized",
  404: "Not Found",
  429: "Too Many Requests",
  503: "Service Unavailable",
} as const;
type Status = keyof typeof WORDS;

interface Call {
  id: string;
  line: RunnerLine;
  link: string;
}

// Closed on this side too: nothing else ends a connection that asked to be
// another one.
const refuse = (socket: Duplex, status: Status): void => {
  socket.end(
    `HTTP/1.1 ${status} ${WORDS[status]}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`,
    () => {
      socket.destroy();
    }
  );
};

const addressOf = (req: IncomingMessage): URL | undefined => {
  const asked = req.url ?? "/";
  return URL.canParse(asked, "http://x")
    ? new URL(asked, "http://x")
    : undefined;
};

export class RunnerLive {
  private readonly door: Pick<RunnerDoor, "runnerOf" | "runners">;
  private opening = 0;
  private readonly times: LiveTimes | undefined;
  private readonly shakes = new WebSocketServer(SHAKES);

  // times: shorter waits, for a test.
  constructor(
    door: Pick<RunnerDoor, "runnerOf" | "runners">,
    times?: LiveTimes
  ) {
    this.door = door;
    this.times = times;
  }

  // Whether this is for here. Then it is answered here, one way or another.
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = addressOf(req);
    if (url?.pathname !== PATH) {
      return false;
    }
    void this.answer({ head, req, socket, url });
    return true;
  }

  private async answer(o: {
    head: Buffer;
    req: IncomingMessage;
    socket: Duplex;
    url: URL;
  }): Promise<void> {
    const { head, req, socket, url } = o;
    socket.on("error", () => {
      socket.destroy();
    });
    if (this.opening >= OPENING) {
      refuse(socket, 429);
      return;
    }
    this.opening += 1;
    let call: Call | Status = 503;
    try {
      call = await this.callOf(req, url);
    } catch {
      // The key can't be looked up now.
    }
    this.opening -= 1;
    if (typeof call === "number") {
      refuse(socket, call);
      return;
    }
    const { id, line, link } = call;
    // It says no by itself to what isn't a WebSocket's handshake.
    this.shakes.handleUpgrade(req, socket, head, (wire) => {
      wire.binaryType = "arraybuffer";
      const live = new Live(wire, this.times);
      if (!line.joined(link, id, live)) {
        live.destroy();
      }
    });
  }

  // For which job it calls, or why it may not.
  private async callOf(req: IncomingMessage, url: URL): Promise<Call | Status> {
    const { runnerOf, runners } = this.door;
    const key = req.headers.authorization?.replace(/^Bearer /u, "") ?? "";
    const runner = RUNNER_KEY.test(key) ? await runnerOf(key) : undefined;
    // Or removed while its key was looked up.
    if (runner === undefined || runners.dropped(runner)) {
      return 401;
    }
    if (runners.stopped) {
      return 503;
    }
    const link = req.headers[WIRE.who];
    const id = url.searchParams.get("job");
    if (!isWireId(link) || !isWireId(id)) {
      return 400;
    }
    const line = runners.line(runner);
    return line.expects(link, id) ? { id, line, link } : 404;
  }
}
