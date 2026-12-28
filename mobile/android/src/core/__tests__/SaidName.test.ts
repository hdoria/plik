import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fetchHttp, phoneHttp } from "../Http";
import type { Fetch } from "../Http";
import { nameToAsk, saidName } from "../SaidName";

// The same names as in the iPhone's SaidNameTests.swift and the desktop app's
// said-name.test.ts.
const NAMES: { refused: { name: string; why: string }[]; shown: string[] } =
  JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "../../../../said-name-cases.json"),
      "utf-8"
    )
  );
const LONGEST = 16 * 1024;
// More than any of these takes, on a busy computer too.
const LONG = 30_000;

const brand = (name: unknown, custom: unknown = true): string =>
  JSON.stringify({ custom, name });
const padded = (bytes: number): string =>
  brand("Acme Works").padStart(bytes, " ");
const sends =
  (
    body: Buffer | string,
    type: string | null = "application/json; charset=utf-8",
    status = 200
  ): RequestListener =>
  (_, response) => {
    response.writeHead(status, type === null ? {} : { "content-type": type });
    response.end(body);
  };

let running: Server[] = [];
let asked: IncomingMessage[] = [];
const serverThat = async (answers: RequestListener): Promise<string> => {
  const server = createServer((request, response) => {
    asked.push(request);
    answers(request, response);
  });
  running.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const said = async (
  answers: RequestListener,
  limit = LONG
): Promise<string | null> =>
  await saidName(await serverThat(answers), { http: fetchHttp, limit });

beforeEach(() => {
  asked = [];
});
afterEach(() => {
  for (const server of running) {
    server.closeAllConnections();
    server.close();
  }
  running = [];
});

describe("the name that a server says", () => {
  it.each(NAMES.shown)("is a company's, as it is: %s", async (name) => {
    expect(nameToAsk(name)).toBe(name);
    await expect(said(sends(brand(name)))).resolves.toBe(name);
  });

  it.each(NAMES.refused.map(({ why, name }) => [why, name]))(
    "is none when it %s",
    async (_, name) => {
      expect(nameToAsk(name)).toBeNull();
      await expect(said(sends(brand(name)))).resolves.toBeNull();
    }
  );

  it.each<[string, RequestListener]>([
    ["an older server, with no brand to read", sends("", null, 404)],
    [
      "one that answers with an error",
      sends(brand("Acme Works"), "application/json", 500),
    ],
    ["one with the product's own brand", sends(brand("PopOS", false))],
    ["one that only seems to have a brand", sends(brand("Acme Works", "true"))],
    ["one that says it with a number", sends(brand("Acme Works", 1))],
    ["a page of something else", sends(brand("Acme Works"), "text/html")],
    ["what is almost JSON", sends(brand("Acme Works"), "application/json-seq")],
    ["what doesn't say what it is", sends(brand("Acme Works"), null)],
    ["what isn't JSON", sends("Acme Works")],
    ["JSON with nothing in it", sends("null")],
    ["a list", sends(`[${brand("Acme Works")}]`)],
    ["a brand with no name", sends(JSON.stringify({ custom: true }))],
    ["a name that is no text", sends(brand(["Acme Works"]))],
    [
      "text that is not UTF-8",
      sends(Buffer.from(brand("Acmé Works"), "latin1")),
    ],
  ])("is none from %s", async (_, answers) => {
    await expect(said(answers)).resolves.toBeNull();
    expect(asked.map(({ url }) => url)).toStrictEqual(["/brand.json"]);
  });

  it("is none where nobody answers", async () => {
    const origin = await serverThat(sends(brand("Acme Works")));
    await new Promise((resolve) => {
      running[0]?.close(resolve);
    });
    await expect(saidName(origin, { http: fetchHttp })).resolves.toBeNull();
  });

  it("is asked for with the address alone, and not somewhere else", async () => {
    const elsewhere = await serverThat(sends(brand("Acme Works")));
    const moves: RequestListener = (_, response) => {
      response.writeHead(302, { location: `${elsewhere}/brand.json` }).end();
    };
    await expect(said(moves)).resolves.toBeNull();
    const [{ headers, method, url }] = asked;
    expect([asked.length, method, url]).toStrictEqual([
      1,
      "GET",
      "/brand.json",
    ]);
    expect(headers).not.toHaveProperty("authorization");
    expect(headers).not.toHaveProperty("cookie");
    expect(headers).not.toHaveProperty("referer");
  });

  // The phone has a cookie for a server whose page it opened, and Expo's fetch
  // sends it unless it is told not to.
  it("is asked for by the fetch of the app, with no cookie", async () => {
    const inits: Parameters<Fetch>[1][] = [];
    const http = phoneHttp(async (_, init) => {
      inits.push(init);
      return await Promise.resolve(
        Response.json({ custom: true, name: "Acme" })
      );
    });
    await expect(saidName("https://acme.example", { http })).resolves.toBe(
      "Acme"
    );
    expect(inits).toMatchObject([
      {
        credentials: "omit",
        headers: { Accept: "application/json" },
        redirect: "manual",
      },
    ]);
  });
});

describe("a server that takes its time or sends too much", () => {
  it.each<[string, RequestListener]>([
    [
      "never answers",
      () => {
        /* Never. */
      },
    ],
    [
      "never finishes",
      (_, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.write(brand("Acme Works"));
      },
    ],
  ])("is let go after a second when it %s", async (_, answers) => {
    const origin = await serverThat(answers);
    const gone = new Promise<void>((resolve) => {
      running[0]?.once("connection", (socket) => {
        socket.once("close", () => {
          resolve();
        });
      });
    });
    const began = performance.now();
    await expect(saidName(origin, { http: fetchHttp })).resolves.toBeNull();
    const took = performance.now() - began;
    // Less than a hair of a second is the clock's own.
    expect(took).toBeGreaterThan(990);
    expect(took).toBeLessThan(5000);
    await gone;
  });

  it("is read up to 16 KB", async () => {
    await expect(said(sends(padded(LONGEST)))).resolves.toBe("Acme Works");
    await expect(said(sends(padded(LONGEST + 1)))).resolves.toBeNull();
    // Small on its way, and large once opened.
    const packed: RequestListener = (_, response) => {
      response.writeHead(200, {
        "content-encoding": "gzip",
        "content-type": "application/json",
      });
      response.end(gzipSync(padded(LONGEST + 1)));
    };
    await expect(said(packed)).resolves.toBeNull();
  });

  it("is let go once it goes past that, with the rest still to come", async () => {
    const goes = new Promise<void>((resolve) => {
      void said((_, response) => {
        response.on("close", () => {
          resolve();
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.write(padded(LONGEST + 1));
      });
    });
    // The test's own time ends long before the limit does.
    await goes;
  });
});
