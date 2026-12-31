// What this server's log says when the media of a call fails (reporter, in
// src/server/calls.ts), with the errors of real requests and a few made by
// hand. The whole log is compared, because what stays out of it matters as much:
// an error's own words can carry an address, or what a service said.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { RequestListener } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo, Server } from "node:net";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reporter } from "../src/server/calls";
import { VoiceService } from "../src/server/voice-service";
import { VOICE_TOKEN } from "./helpers/fake-voice-service";

const CALL = "0f8b6a52-5d0c-4d5e-9b39-6f0f3b1c2d3e";

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf-8");
// A certificate for 127.0.0.1 that no list of trusted ones has.
const UNKNOWN = {
  cert: fixture("test-root.crt"),
  key: fixture("test-root.key"),
};

const failureOf = async (asked: Promise<unknown>): Promise<unknown> => {
  try {
    await asked;
  } catch (error) {
    return error;
  }
  throw new Error("What was asked didn't fail");
};

// A failure over the one that caused it, with a code of its own or without.
const under = (cause: unknown, code?: string): Error =>
  Object.assign(new Error("secret words", { cause }), { code });

describe("what the log says of a call's media", () => {
  let log: string[];
  let report: (error: unknown) => void;
  let server: Server | undefined;

  beforeEach(() => {
    log = [];
    vi.spyOn(console, "error").mockImplementation((...said: unknown[]) => {
      log.push(said.map(String).join(" "));
    });
    report = reporter();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server?.listening === true) {
      server.close();
      await once(server, "close");
    }
  });

  const listening = async (at: Server): Promise<string> => {
    server = at;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it listens on a port, never on a pipe
    const { port } = server.address() as AddressInfo;
    return `127.0.0.1:${port}`;
  };
  const serviceAt = async (answer?: RequestListener): Promise<URL> =>
    new URL(`http://${await listening(createServer(answer))}`);

  it("says why the voice service can't be reached, once, and not where it is", async () => {
    const service = await serviceAt();
    server?.close();
    await once(server!, "close");
    const voice = new VoiceService({ service, token: VOICE_TOKEN }, "acme");

    const failure = await failureOf(voice.open(CALL));
    // The address is there to be said.
    expect(failure).toHaveProperty(
      "cause.message",
      expect.stringContaining(service.host)
    );
    report(failure);
    report(failure);
    expect(log).toStrictEqual(["[server] calls: TypeError ECONNREFUSED"]);
  });

  it("says nothing of what the voice service wrote", async () => {
    const service = await serviceAt((_req, res) => {
      res.end("secret words");
    });
    const voice = new VoiceService({ service, token: VOICE_TOKEN }, "acme");

    const failure = await failureOf(voice.people(CALL));
    expect(failure).toHaveProperty(
      "message",
      expect.stringContaining("secret words")
    );
    report(failure);
    expect(log).toStrictEqual(["[server] calls: SyntaxError"]);
  });

  it("says that the voice service's certificate isn't accepted", async () => {
    let asked = 0;
    const host = await listening(
      createSecureServer(UNKNOWN, (_req, res) => {
        asked += 1;
        res.end();
      })
    );
    const service = new URL(`https://${host}`);
    const voice = new VoiceService({ service, token: VOICE_TOKEN }, "acme");

    report(await failureOf(voice.open(CALL)));
    expect(log).toStrictEqual([
      "[server] calls: TypeError DEPTH_ZERO_SELF_SIGNED_CERT",
    ]);
    // Still refused: the token was never sent.
    expect(asked).toBe(0);
  });

  it("says that https was asked of what speaks only http", async () => {
    const plain = createServer();
    // Node would cut the connection right after answering, and on some systems
    // the cut arrives first.
    plain.on("clientError", (_error, socket) => {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    });
    const service = new URL(`https://${await listening(plain)}`);
    const voice = new VoiceService({ service, token: VOICE_TOKEN }, "acme");

    const failure = await failureOf(voice.open(CALL));
    // The name is OpenSSL's, and could be another in the next version of Node.
    expect(failure).toHaveProperty(
      "cause.code",
      expect.stringMatching(/^ERR_SSL_[A-Z_]{4,}$/u)
    );
    report(failure);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what was just checked
    const { code } = (failure as { cause: { code: string } }).cause;
    expect(log).toStrictEqual([`[server] calls: TypeError ${code}`]);
  });

  it("says that a certificate is for another name, and not the name", () => {
    const words = "Host: voice.example. is not in the cert's altnames";
    report(
      under(
        Object.assign(new Error(words), {
          cert: { subject: { CN: "other.example" } },
          code: "ERR_TLS_CERT_ALTNAME_INVALID",
          host: "voice.example",
          reason: words,
        })
      )
    );
    expect(log).toStrictEqual([
      "[server] calls: Error ERR_TLS_CERT_ALTNAME_INVALID",
    ]);
  });

  it("says a code only when it is one, and the error's own first", () => {
    report(under({ code: "ECONNRESET" }, "EPIPE"));
    report(under({ code: "ECONNRESET" }));
    report(under({ code: "10.0.0.2:7880" }));
    // As long as a certificate's code, and in the same letters.
    const key = "SECRET7".repeat(4);
    report(under({ code: key }));
    report(under(undefined, key));
    report(under(new Error("unexpected redirect")));
    expect(log).toStrictEqual([
      "[server] calls: Error EPIPE",
      "[server] calls: Error ECONNRESET",
      "[server] calls: Error",
    ]);
  });
});
