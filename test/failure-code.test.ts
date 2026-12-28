// The code the server's log gives of a failure (failureCode, in
// src/server/failure-code.ts): the long ones of certificates and TLS, and
// nothing else that is as long. And the log of the pages when a new connection
// finds a certificate of the database that isn't accepted.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo, Server } from "node:net";
import path from "node:path";
import { TLSSocket } from "node:tls";

import { afterEach, describe, expect, it } from "vitest";

import { openPool } from "../src/core/postgres/installation";
import type { RevocationLog } from "../src/core/postgres/revocations";
import { failureCode } from "../src/server/failure-code";
import { PostgresChatPages } from "../src/server/postgres-chat";

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf-8");

// As long as a code, and in the same letters, as some keys are.
const KEY = "SECRET7".repeat(4);

describe("the code of a failure", () => {
  it.each([
    "ECONNREFUSED",
    "57P01",
    "CERT_HAS_EXPIRED",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "ERROR_IN_CERT_NOT_AFTER_FIELD",
    "ERROR_IN_CERT_NOT_BEFORE_FIELD",
    "ERR_TLS_CERT_ALTNAME_FORMAT",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
    "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "ERR_SSL_WRONG_VERSION_NUMBER",
    "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
    "ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE",
  ])("is %s", (code) => {
    expect(failureCode({ code })).toBe(code);
  });

  it.each([
    ["a key", KEY],
    ["a key after how a certificate's begins", `UNABLE_TO_${KEY}`],
    ["a key before a code", `${KEY} DEPTH_ZERO_SELF_SIGNED_CERT`],
    ["a key before how TLS's begins", `${KEY}_ERR_SSL_NO`],
    ["two keys after how TLS's begins", `ERR_SSL_${KEY}${KEY}`],
    ["an address", "ERR_SSL_10.0.0.2:7880"],
    ["a path", `ERR_SSL_SSL/${KEY}`],
    ["words", "ERR_SSL_wrong version number"],
    ["a list", ["ERR_SSL_WRONG_VERSION_NUMBER"]],
    ["nothing", undefined],
  ])("isn't %s", (_what, code) => {
    expect(failureCode({ code })).toBeUndefined();
  });
});

describe("a database whose certificate isn't accepted", () => {
  const servers: Server[] = [];
  const listening = async (server: Server): Promise<number> => {
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it listens on a port, never on a pipe
    return (server.address() as AddressInfo).port;
  };

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(async (server) => {
        server.close();
        await once(server, "close");
      })
    );
  });

  it("is what the log says of what a page asked", async () => {
    const port = await listening(
      createServer((socket) => {
        socket.on("error", () => {
          socket.destroy();
        });
        // PostgreSQL's yes to the question that opens a connection with TLS.
        socket.once("data", () => {
          socket.write("S");
          const secure = new TLSSocket(socket, {
            cert: fixture("test-root.crt"),
            isServer: true,
            key: fixture("test-root.key"),
          });
          secure.on("error", () => {
            secure.destroy();
          });
        });
      })
    );
    const pool = openPool({ host: "127.0.0.1", port, ssl: true, user: "chat" });
    const log: string[] = [];
    // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment, typescript/no-unsafe-type-assertion -- nobody's access is taken away here, and Windows can't start a real one
    const chat = new PostgresChatPages(pool, {} as RevocationLog, {
      installation: { name: "Pomar" },
      log: (line) => {
        log.push(line);
      },
    });
    const pages = await listening(
      createHttpServer((req, res) => {
        chat.handle(req, res, new URL(req.url ?? "/", "http://x"), {
          about: "",
          id: "ana",
          name: "Ana Ficticia",
          role: "owner",
        });
      })
    );

    const answer = await fetch(
      `http://127.0.0.1:${pages}/artifact/0f8b6a52-5d0c-4d5e-9b39-6f0f3b1c2d3e/a.txt`,
      { headers: { connection: "close" } }
    );
    await answer.text();
    expect(answer.status).toBe(503);
    expect(log).toStrictEqual([
      "[server] postgres attachment failed: Error DEPTH_ZERO_SELF_SIGNED_CERT",
    ]);
    await chat.stop();
    await pool.end();
  });
});
