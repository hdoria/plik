import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { displayNameProblem } from "../../../../../src/shared/product";
import { brandName, BrandNames, readBrand } from "../Brand";
import type { Said } from "../Brand";
import { NO_CONTACT, contactText, keptContact } from "../Contact";
import type { Contact } from "../Contact";
import { fetchHttp } from "../Http";

const A = "server-a";
const B = "server-b";
const HELP: Contact = {
  email: "help@acme.example",
  page: "https://help.acme.example/",
  privacy: "/brand/legal/privacy",
};
const ANSWER = JSON.stringify({
  legal: { privacy: HELP.privacy },
  name: "Acme Works",
  support: { email: HELP.email, url: HELP.page },
});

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
  const said = async (body: string, status = 200): Promise<Said | null> => {
    const origin = await site((request, response) => {
      const asked = request.url === "/brand.json";
      response.writeHead(asked ? status : 404);
      response.end(body);
    });
    return await readBrand(origin, { http: fetchHttp });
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
    ).resolves.toStrictEqual({ contact: NO_CONTACT, name: "Acme Works" });
    await expect(said(ANSWER)).resolves.toStrictEqual({
      contact: HELP,
      name: "Acme Works",
    });
  });

  it.each([
    '{"name":7}',
    '{"name":""}',
    '{"shortName":"Acme"}',
    '{"support":{"email":"help@acme.example"}}',
    '["Acme"]',
    '"Acme"',
    "<html>Acme</html>",
    "",
    `{"name":"Acme Works","rest":"${"a".repeat(64 * 1024)}"}`,
  ])("says no name for an answer that can't be used (%#)", async (body) => {
    await expect(said(body)).resolves.toBeNull();
  });

  it("says no name for what isn't a 200", async () => {
    await expect(said(ANSWER, 404)).resolves.toBeNull();
  });

  it("gives up on a server that never answers", async () => {
    const origin = await site(() => {
      /* Never. */
    });
    await expect(
      readBrand(origin, { http: fetchHttp, patience: 100 })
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
      readBrand(origin, { http: fetchHttp })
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
      readBrand(origin, { http: fetchHttp })
    ).resolves.toBeNull();
    expect(reached).toStrictEqual([]);
    expect(key).toBeUndefined();
  });
});

describe("the name the app's words say", () => {
  let phone: Map<string, string>;
  let contacts: Map<string, string>;
  let names: BrandNames;
  const book = (): BrandNames =>
    new BrandNames("Product", {
      read: (server) => ({
        contact: keptContact(contacts.get(server) ?? null),
        name: phone.get(server) ?? null,
      }),
      write: (server, said) => {
        if (said === null) {
          phone.delete(server);
          contacts.delete(server);
        } else {
          phone.set(server, said.name);
          contacts.set(server, contactText(said.contact));
        }
      },
    });
  const says =
    (name: string | null, contact: Contact = NO_CONTACT) =>
    async () =>
      await Promise.resolve(name === null ? null : { contact, name });

  beforeEach(() => {
    phone = new Map();
    contacts = new Map();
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
    let answer: (said: Said) => void = () => {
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
    answer({ contact: NO_CONTACT, name: "Acme Works" });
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
      return await Promise.resolve({ contact: HELP, name: "Acme Works" });
    });
    expect(names.name).toBe("Product");
    expect([...phone, ...contacts]).toStrictEqual([]);
    expect([names.contactOf(A), names.contactOf(B)]).toStrictEqual([
      null,
      null,
    ]);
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

  describe("who answers on the server", () => {
    it("is what it said, and holds without a connection", async () => {
      expect(names.contactOf(A)).toBeNull();
      await names.renew(A, says("Acme Works", HELP));
      expect(names.contactOf(A)).toStrictEqual(HELP);
      names = book();
      names.opened(A);
      await names.renew(A, says(null));
      expect(names.contactOf(A)).toStrictEqual(HELP);
    });

    it("is told from a server that answered and gives none", async () => {
      phone.set(A, "Acme Works");
      await names.renew(A, says(null));
      expect(names.contactOf(A)).toBeNull();
      let told = 0;
      names.subscribe(() => {
        told += 1;
      });
      await names.renew(A, says("Acme Works"));
      expect(names.contactOf(A)).toStrictEqual(NO_CONTACT);
      expect(told).toBe(1);
      names = book();
      names.opened(A);
      expect(names.contactOf(A)).toStrictEqual(NO_CONTACT);
    });

    it("goes when the server no longer says it", async () => {
      await names.renew(A, says("Acme Works", HELP));
      await names.renew(
        A,
        says("Acme Works", { ...HELP, email: null, privacy: null })
      );
      expect(names.contactOf(A)).toStrictEqual({
        ...NO_CONTACT,
        page: HELP.page,
      });
      await names.renew(A, says("Acme Works"));
      expect(names.contactOf(A)).toStrictEqual(NO_CONTACT);
      names = book();
      names.opened(A);
      expect(names.contactOf(A)).toStrictEqual(NO_CONTACT);
    });

    it("is never said of another server", async () => {
      await names.renew(A, says("Acme Works", HELP));
      expect(names.contactOf(B)).toBeNull();
      names.opened(B);
      expect([names.contactOf(A), names.contactOf(B)]).toStrictEqual([
        null,
        null,
      ]);
      await names.renew(
        B,
        says("Other", { ...NO_CONTACT, email: "b@b.example" })
      );
      names.opened(A);
      expect(names.contactOf(A)).toStrictEqual(HELP);
      names.left(A);
      expect(names.contactOf(A)).toBeNull();
    });

    it("goes with the access to the server", async () => {
      await names.renew(A, says("Acme Works", HELP));
      names.erase(A);
      expect(names.contactOf(A)).toBeNull();
      names.opened(A);
      expect(names.contactOf(A)).toBeNull();
      expect([...contacts]).toStrictEqual([]);
    });

    it("is checked again when it is read from the phone", () => {
      contacts.set(
        A,
        '{"support":{"email":"help@acme.example\\n,eve@evil.example","url":"http://evil.example"},"legal":{"privacy":"https://evil.example/brand/legal/privacy"}}'
      );
      names.opened(A);
      expect(names.contactOf(A)).toStrictEqual(NO_CONTACT);
      contacts.set(A, "{");
      names.opened(A);
      expect(names.contactOf(A)).toBeNull();
    });

    it("tells who shows it, only when it changes", async () => {
      let told = 0;
      await names.renew(A, says("Acme Works", HELP));
      names.subscribe(() => {
        told += 1;
      });
      await names.renew(A, says("Acme Works", { ...HELP }));
      expect(told).toBe(0);
      await names.renew(A, says("Acme Works", { ...HELP, page: null }));
      expect(told).toBe(1);
      contacts.set(B, contactText({ ...HELP, page: null }));
      phone.set(B, "Acme Works");
      names.opened(B);
      expect(told).toBe(2);
    });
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
