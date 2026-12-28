import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { displayNameProblem } from "../../../../../src/shared/product";
import { brandName, BrandNames, readBrandName } from "../Brand";
import { fetchHttp } from "../Http";

const A = "server-a";
const B = "server-b";

// The same as in the iPhone's BrandTests.swift.
describe("a server's name", () => {
  it.each([
    "Acme Works",
    "Ação & Cia.",
    "42",
    "D'Ávila (Sul) + 1",
    "株式会社",
    "ガラス工房",
    "شَرِكَة النُّور",
    "हिंदी प्रकाशन",
    "a".repeat(40),
  ])("takes %j, as the page does", (name) => {
    expect(brandName(name)).toBe(name);
    expect(displayNameProblem(name, "name", 40)).toBeUndefined();
  });

  it.each([
    "",
    " ",
    " Acme",
    "Acme ",
    "Acme\n",
    "Acme\nWorks",
    "<b>Acme</b>",
    "%@",
    "-Acme",
    "Acme\u202EskroW",
    "Acme\u200B",
    "\u3164",
    "Acme\u3164",
    "Ac\u034Fme",
    "\u{13441}",
    "Acme\u{13442}",
    "Acme\u2D7FWorks",
    "Acme\u{1107F}",
    "Acme\u{16FE4}",
    "葛\u{E0100}飾",
    "a".repeat(41),
    7,
    true,
    null,
    undefined,
    ["Acme"],
    { name: "Acme" },
  ])("refuses %j, as the page does", (name) => {
    expect(brandName(name)).toBeNull();
    expect(displayNameProblem(name, "name", 40)).toBeDefined();
  });
});

describe("reading /brand.json", () => {
  let servers: Server[] = [];
  const site = async (answer: RequestListener): Promise<string> => {
    const server = createServer(answer);
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const said = async (body: string, status = 200): Promise<string | null> => {
    const origin = await site((request, response) => {
      const asked = request.url === "/brand.json";
      response.writeHead(asked ? status : 404);
      response.end(body);
    });
    return await readBrandName(origin, { http: fetchHttp });
  };
  afterEach(() => {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
    servers = [];
  });

  it("is what it says", async () => {
    await expect(
      said('{"name":"Acme Works","shortName":"Acme","custom":true}')
    ).resolves.toBe("Acme Works");
  });

  it.each([
    '{"name":7}',
    '{"name":""}',
    '{"shortName":"Acme"}',
    '["Acme"]',
    '"Acme"',
    "<html>Acme</html>",
    "",
    `{"name":"Acme Works","rest":"${"a".repeat(64 * 1024)}"}`,
  ])("says no name for an answer that can't be used (%#)", async (body) => {
    await expect(said(body)).resolves.toBeNull();
  });

  it("says no name for what isn't a 200", async () => {
    await expect(said('{"name":"Acme Works"}', 404)).resolves.toBeNull();
  });

  it("gives up on a server that never answers", async () => {
    const origin = await site(() => {
      /* Never. */
    });
    await expect(
      readBrandName(origin, { http: fetchHttp, patience: 100 })
    ).resolves.toBeNull();
  });

  it("says no name for a server that isn't there", async () => {
    const origin = await site(() => {
      /* Closed before it is asked. */
    });
    await new Promise((resolve) => {
      servers[0]?.close(resolve);
    });
    await expect(
      readBrandName(origin, { http: fetchHttp })
    ).resolves.toBeNull();
  });

  it("doesn't follow the server somewhere else, and sends no key", async () => {
    const reached: string[] = [];
    let key: string | undefined = "unread";
    const other = await site((request, response) => {
      reached.push(request.url ?? "");
      response.end('{"name":"Other"}');
    });
    const origin = await site((request, response) => {
      key = request.headers.authorization;
      response.writeHead(302, { location: `${other}/brand.json` });
      response.end();
    });
    await expect(
      readBrandName(origin, { http: fetchHttp })
    ).resolves.toBeNull();
    expect(reached).toStrictEqual([]);
    expect(key).toBeUndefined();
  });
});

describe("the name the app's words say", () => {
  let phone: Map<string, string>;
  let names: BrandNames;
  const book = (): BrandNames =>
    new BrandNames("Product", {
      read: (server) => phone.get(server) ?? null,
      write: (server, name) => {
        if (name === null) {
          phone.delete(server);
        } else {
          phone.set(server, name);
        }
      },
    });
  const says = (name: string | null) => async () => await Promise.resolve(name);

  beforeEach(() => {
    phone = new Map();
    names = book();
  });

  it("is the product's with no server, and the server's with one open", async () => {
    expect(names.name).toBe("Product");
    await names.renew(A, says("Acme Works"));
    expect(names.name).toBe("Acme Works");
    names.left(A);
    expect(names.name).toBe("Product");
  });

  it("holds the last one without a connection", async () => {
    await names.renew(A, says("Acme Works"));
    names = book();
    names.opened(A);
    expect(names.name).toBe("Acme Works");
    await names.renew(A, says(null));
    expect(names.name).toBe("Acme Works");
    expect([...phone]).toStrictEqual([[A, "Acme Works"]]);
  });

  it("is the product's on a server that never said one", async () => {
    await names.renew(A, says(null));
    expect(names.name).toBe("Product");
    expect([...phone]).toStrictEqual([]);
  });

  it("checks what is kept too", () => {
    phone.set(A, "<b>");
    names.opened(A);
    expect(names.name).toBe("Product");
  });

  it("is each server's own", async () => {
    await names.renew(A, says("Acme Works"));
    names.opened(B);
    expect(names.name).toBe("Product");
    // Its screen goes after the next one came.
    names.left(A);
    await names.renew(B, says("Other"));
    expect(names.name).toBe("Other");
    names.opened(A);
    expect(names.name).toBe("Acme Works");
  });

  it("doesn't wait: the last one shows while the server is asked", async () => {
    phone.set(A, "Acme");
    let answer: (name: string) => void = () => {
      throw new Error("not asked");
    };
    const renewed = names.renew(
      A,
      async () =>
        await new Promise((resolve) => {
          answer = resolve;
        })
    );
    expect(names.name).toBe("Acme");
    answer("Acme Works");
    await renewed;
    expect(names.name).toBe("Acme Works");
  });

  it.each<[string, () => void]>([
    ["left", () => names.left(A)],
    ["opened another", () => names.opened(B)],
    ["lost the access", () => names.erase(A)],
  ])("changes nothing when it comes after the person %s", async (_, ends) => {
    await names.renew(A, async () => {
      ends();
      return await Promise.resolve("Acme Works");
    });
    expect(names.name).toBe("Product");
    expect([...phone]).toStrictEqual([]);
  });

  it("leaves nothing of a server that is forgotten, and leaves the open one alone", async () => {
    phone.set(B, "Other");
    await names.renew(A, says("Acme Works"));
    names.erase(B);
    expect(names.name).toBe("Acme Works");
    expect([...phone]).toStrictEqual([[A, "Acme Works"]]);
    names.erase(A);
    expect(names.name).toBe("Product");
    expect([...phone]).toStrictEqual([]);
  });

  it("tells who shows it, only when it changes", async () => {
    let told = 0;
    const stop = names.subscribe(() => {
      told += 1;
    });
    await names.renew(A, says("Acme Works"));
    await names.renew(A, says("Acme Works"));
    expect(told).toBe(1);
    stop();
    names.left(A);
    expect(told).toBe(1);
  });
});
