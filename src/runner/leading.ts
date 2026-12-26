// Where the code of a box goes, once it may (docs/adr/0016): what the way out
// (out.ts) does with the calls the link hands it. It has nothing of the link's:
// no key, no box, and no say in whether the code may go.
//
// It reads what the code wants, and the link asks the server. Then the name is
// looked up once, every address it gives has to be of the internet, and the
// connection goes to one of those, since a second lookup could answer
// differently (DNS rebinding). A redirect is the code's to follow, through here
// again. Only TCP goes out. What is said over https is never read, and of plain
// http only the heads are.
import { once } from "node:events";
import { connect, isIP } from "node:net";
import type { LookupFunction, Socket, TcpNetConnectOpts } from "node:net";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { blocks, family, publicAddress } from "../shared/public-address.ts";
import { answerOf, headOf, requestOf } from "./head.ts";
import type { Asked } from "./head.ts";
import { Names } from "./names.ts";
import type { Address } from "./names.ts";
import { outRequest } from "./out-protocol.ts";
import type { OutRequest, Range, Went } from "./out-protocol.ts";
import { lineOf, LITTLE_WAITS, readLine } from "./protocol.ts";
import type { BoxRefusal } from "./protocol.ts";
import { bareName, placeUrl } from "./wire.ts";

export interface LeadingOptions {
  // The one environment it serves is over.
  leave: () => void;
  // For tests: who connects and for how long it tries, the lookup, and which
  // addresses count as public.
  connectMs?: number;
  dial?: (o: TcpNetConnectOpts) => Socket;
  isPublic?: (ip: string) => boolean;
  lookup?: (host: string) => Promise<Address[]>;
}

const CONNECT_MS = 10_000;
// How often a site may say that it is still there before it answers.
const MOST_WAITS = 8;
// For the link to read the last of it.
const LINGER_MS = 500;
// Of a call: two pipelines take a few more than Node warns about.
const LISTENERS = 20;

// Answers with what was checked, whatever it is asked.
const only =
  (to: Address[]): LookupFunction =>
  (_host, o, done) => {
    const [first] = to;
    if (o.all === true) {
      done(null, to);
    } else {
      done(null, first?.address ?? "", first?.family);
    }
  };

// A request's own bytes. Another request after them isn't for the same site.
const first = (bytes: number): Transform => {
  let left = bytes;
  return new Transform({
    ...LITTLE_WAITS,
    transform(part: Buffer, _encoding, done) {
      const of = part.subarray(0, left);
      left -= of.length;
      done(null, of);
    },
  });
};

// Plain http. The site may answer before it has the whole request, hang up at
// any time, or say what nobody asked for.
const plainly = async (
  { body, head, waits }: NonNullable<Asked["plain"]>,
  call: Socket,
  site: Socket
): Promise<void> => {
  site.write(head, "latin1");
  if (waits) {
    call.write("HTTP/1.1 100 Continue\r\n\r\n");
  }
  call.pipe(first(body)).pipe(site);
  let answer: string | undefined = "more";
  try {
    for (let n = 0; answer === "more" && n <= MOST_WAITS; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      answer = answerOf(await headOf(site));
    }
  } catch {
    answer = undefined;
  }
  if (answer === undefined || answer === "more") {
    call.end(
      "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    );
    return;
  }
  call.write(answer, "latin1");
  await pipeline(site, call);
};

// One request, and then the call is over.
const lead = async (
  { plain }: Asked,
  line: Socket,
  site: Socket
): Promise<void> => {
  try {
    if (plain === undefined) {
      // https, and whatever else the code says over a line of its own.
      line.write("HTTP/1.1 200 OK\r\n\r\n");
      await Promise.all([pipeline(line, site), pipeline(site, line)]);
    } else {
      await plainly(plain, line, site);
    }
  } catch {
    line.destroy();
  }
  line.unpipe();
  line.resume();
  setTimeout(() => {
    line.destroy();
  }, LINGER_MS);
};

// A call the link handed over. Undefined: its head has not all come.
interface Call {
  asked: Asked | undefined;
  line: Socket;
}

export class Leading {
  private readonly calls = new Map<string, Call>();
  private env: string | undefined;
  private readonly names = new Names();
  private readonly o: LeadingOptions;

  constructor(o: LeadingOptions) {
    this.o = o;
  }

  // One connection of the link's.
  async serve(link: Socket): Promise<void> {
    // One that hangs up in the middle is not this program's end.
    link.on("error", () => {
      link.destroy();
    });
    try {
      const request = outRequest(await readLine(link));
      if (request === undefined) {
        link.end(lineOf({ error: "invalid", ok: false }));
      } else {
        await this.answer(request, link);
      }
    } catch {
      link.destroy();
    }
  }

  private async answer(request: OutRequest, link: Socket): Promise<void> {
    const refuse = (error: BoxRefusal): void => {
      // What it still sends is thrown away, or its end would never be seen.
      link.resume().end(lineOf({ error, ok: false }));
    };
    if (request.op === "look") {
      link.end(lineOf({ ok: true }));
      return;
    }
    if (request.op === "open") {
      if (this.env !== undefined) {
        refuse("taken");
        return;
      }
      this.env = request.env;
      link.once("end", this.o.leave).once("close", this.o.leave);
      link.resume().write(lineOf({ ok: true }));
      return;
    }
    if (request.env !== this.env) {
      refuse("not-open");
      return;
    }
    const { id } = request;
    if (request.op === "read") {
      if (this.calls.has(id)) {
        refuse("taken");
      } else if (!(await this.read(id, link))) {
        refuse("invalid");
      }
    } else if (request.op === "go") {
      const went = await this.go(id, request.kept);
      link.end(lineOf({ ok: true, went }));
    } else {
      this.calls.get(id)?.line.destroy();
      link.end(lineOf({ ok: true }));
    }
  }

  // Says where the call wants to go. False: it isn't a request.
  private async read(id: string, line: Socket): Promise<boolean> {
    line.setMaxListeners(LISTENERS);
    const call: Call = { asked: undefined, line };
    this.calls.set(id, call);
    line.once("close", () => {
      this.calls.delete(id);
    });
    // For as long as the link waits for it.
    const asked = requestOf(await headOf(line));
    if (asked === undefined) {
      return false;
    }
    call.asked = asked;
    line.write(lineOf({ host: asked.host, ok: true, port: asked.port }));
    return true;
  }

  private async go(id: string, kept: Range[]): Promise<Went> {
    const { asked, line } = this.calls.get(id) ?? {};
    const url = asked && placeUrl(asked.host, asked.port);
    if (asked === undefined || line === undefined || url === undefined) {
      return "failed";
    }
    // Once for each call.
    this.calls.delete(id);
    this.calls.set(id, { asked: undefined, line });
    const name = bareName(url);
    let site: Socket;
    try {
      const to = await this.addresses(name);
      const isPublic = this.o.isPublic ?? publicAddress;
      const ours = blocks(kept);
      const inside = to.some(
        ({ address }) =>
          !isPublic(address) || ours.check(address, family(address))
      );
      if (inside) {
        return "inside";
      }
      if (to.length === 0 || line.destroyed) {
        return "failed";
      }
      site = this.dial(to, name, asked.port);
      // Whoever called may give up before there is an answer.
      line.once("close", () => {
        site.destroy();
      });
      await Promise.race([
        once(site, "connect"),
        once(site, "close").then(() => {
          throw new Error("It did not connect");
        }),
      ]);
    } catch {
      return "failed";
    }
    void lead(asked, line, site);
    return "open";
  }

  private async addresses(name: string): Promise<Address[]> {
    return isIP(name) === 0
      ? await (this.o.lookup ?? this.names.find)(name)
      : [{ address: name, family: isIP(name) }];
  }

  // To an address that was checked, and only for so long until it is there.
  private dial(to: Address[], host: string, port: number): Socket {
    const site = (this.o.dial ?? connect)({
      ...LITTLE_WAITS,
      allowHalfOpen: true,
      host,
      lookup: only(to),
      port,
    });
    site.on("error", () => {
      site.destroy();
    });
    const late = setTimeout(() => {
      site.destroy();
    }, this.o.connectMs ?? CONNECT_MS);
    site.once("connect", () => {
      clearTimeout(late);
    });
    site.once("close", () => {
      clearTimeout(late);
    });
    return site;
  }
}
