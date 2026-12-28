// The built server refuses an address that a proxy may read as another
// (src/server/odd-path.ts), before any route and also for a WebSocket. Needs
// `npm run build` and Docker: runs only with POSTGRES_PROOF=1.
import { connect } from "node:net";
import { text } from "node:stream/consumers";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";

const UPGRADE = [
  "connection: upgrade",
  "upgrade: websocket",
  "sec-websocket-version: 13",
  "sec-websocket-key: AAAAAAAAAAAAAAAAAAAAAA==",
];

describe.skipIf(!builtServerReady)("an odd address, on a server", () => {
  let server: BuiltServer;
  // As it is written: a client would tidy it first.
  const statusOf = async (
    method: string,
    asked: string,
    headers: readonly string[] = ["connection: close"]
  ): Promise<number> => {
    const { hostname, port } = new URL(server.url);
    const socket = connect(Number(port), hostname);
    socket.setTimeout(10_000, () => {
      socket.destroy(new Error("No answer"));
    });
    const lines = [`${method} ${asked} HTTP/1.1`, "host: a", ...headers];
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    const answer = await text(socket);
    return Number(answer.split(" ")[1]);
  };

  beforeAll(async () => {
    server = await builtServer("Pomar");
    await server.start({});
  }, 300_000);

  afterAll(async () => {
    await server.clean();
  }, 120_000);

  it("gets to no route", async () => {
    await expect(statusOf("GET", "/brand.json")).resolves.toBe(200);
    await expect(
      Promise.all([
        statusOf("GET", "//a/brand.json"),
        statusOf("GET", "/\\a/brand.json"),
        statusOf("GET", "http://a/brand.json"),
        statusOf("POST", "//a/pair"),
      ])
    ).resolves.toStrictEqual([400, 400, 400, 400]);
  }, 30_000);

  it("becomes no WebSocket", async () => {
    // The door for the agents' computers, which asks for their key.
    await expect(statusOf("GET", "/runner/live", UPGRADE)).resolves.toBe(401);
    await expect(
      Promise.all([
        statusOf("GET", "//a/runner/live", UPGRADE),
        statusOf("GET", "/\\a/runner/live", UPGRADE),
        statusOf("GET", "http://a/runner/live", UPGRADE),
      ])
    ).resolves.toStrictEqual([400, 400, 400]);
  }, 30_000);
});
