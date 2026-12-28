// What this server's log says when the media of a call fails (reporter, in
// src/server/calls.ts), with the errors of real requests and a few made by
// hand. The whole log is compared, because what stays out of it matters as much:
// an error's own words can carry an address, or what a service said.
import { once } from "node:events";
import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reporter } from "../src/server/calls";
import { VoiceService } from "../src/server/voice-service";
import { VOICE_TOKEN } from "./helpers/fake-voice-service";

const CALL = "0f8b6a52-5d0c-4d5e-9b39-6f0f3b1c2d3e";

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

  const serviceAt = async (answer?: RequestListener): Promise<URL> => {
    server = createServer(answer);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it listens on a port, never on a pipe
    const { port } = server.address() as AddressInfo;
    return new URL(`http://127.0.0.1:${port}`);
  };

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

  it("says a code only when it is one, and the error's own first", () => {
    report(under({ code: "ECONNRESET" }, "EPIPE"));
    report(under({ code: "ECONNRESET" }));
    report(under({ code: "10.0.0.2:7880" }));
    report(under(new Error("unexpected redirect")));
    expect(log).toStrictEqual([
      "[server] calls: Error EPIPE",
      "[server] calls: Error ECONNRESET",
      "[server] calls: Error",
    ]);
  });
});
