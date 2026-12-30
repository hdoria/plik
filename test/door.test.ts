// Signing in on the desktop app's own page (src/main/door.ts): which address it
// talks to, what it shows at each step and what it does with each answer.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { Door } from "../src/main/door";
import { ServerDoor } from "../src/main/server-door";
import { chosenServer } from "../src/main/server-setting";
import { langOf, setLang } from "../src/shared/lang";
import { parseProduct, PRODUCT } from "../src/shared/product";
import { typedServer } from "../src/shared/server-address";
import { inviteLink, parsePairing } from "../src/shared/servers";

setLang(langOf("en-US"));

const ORIGIN = "https://popos.example.com";
const FLOW = "f".repeat(43);
const PROVEN = "g".repeat(43);
const KEY = `p_${"k".repeat(43)}`;
const HELLO = { email: true, name: "Pomar", server: "popos" };

interface Sent {
  body: Record<string, unknown>;
  method: string;
  url: string;
}
type Reply = (sent: Sent) => [number, unknown] | undefined;

let sent: Sent[] = [];
let kept: [string, string][] = [];
const silent: Reply = () => {};
let reply = silent;
let changes = 0;
let canKeep = true;

const fetcher = async (
  input: URL | RequestInfo,
  init?: RequestInit
): Promise<Response> => {
  await Promise.resolve();
  const request = {
    body: z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}")),
    method: init?.method ?? "GET",
    url: typeof input === "string" ? input : "",
  };
  sent.push(request);
  // Whatever the server answers, its redirects go nowhere.
  if (init?.redirect !== "manual") {
    throw new Error("a request that follows redirects");
  }
  const answer = reply(request);
  if (!answer) {
    throw new TypeError("no route");
  }
  const [status, said] = answer;
  return Response.json(said, { status });
};

const doorTo = (server?: string): Door =>
  new Door({
    canKeep: () => canKeep,
    changed: () => {
      changes += 1;
    },
    door: (origin) =>
      new ServerDoor(origin, { name: "Mac", platform: "macos" }, fetcher),
    keep: async (origin, key) => {
      await Promise.resolve();
      kept.push([origin, key]);
    },
    lang: () => "en",
    server: () => server,
  });

const server =
  (more: Partial<Record<string, [number, unknown]>> = {}): Reply =>
  ({ body, method, url }) => {
    if (method === "GET") {
      return url.includes("invite=")
        ? (more.invite ?? [200, {}])
        : (more.hello ?? [200, HELLO]);
    }
    const what = url.endsWith("/join") ? "join-invite" : String(body.do);
    return (
      more[what] ??
      (what === "email"
        ? [200, { email: body.email, flow: FLOW, resendIn: 30 }]
        : [200, { key: KEY }])
    );
  };

beforeEach(() => {
  sent = [];
  kept = [];
  changes = 0;
  canKeep = true;
  reply = server();
});
describe("the address", () => {
  it.each([
    ["popos.example.com", ORIGIN],
    [" https://popos.example.com/#/c/1?x=1 ", ORIGIN],
    ["localhost:8790", "http://localhost:8790"],
    ["http://127.0.0.1:8790/", "http://127.0.0.1:8790"],
    ["http://popos.example.com", undefined],
    ["http://127.0.0.1.example.com", undefined],
    ["https://popos.example.com@evil.example", undefined],
    ["ana@example.com", undefined],
    ["ftp://popos.example.com", undefined],
    ["file:///etc/passwd", undefined],
    ["two words", undefined],
    ["", undefined],
  ])("typed as %j is %j", (typed, origin) => {
    expect(typedServer(typed)).toBe(origin);
  });

  it("comes from the computer's file first, then from the build", () => {
    const data = mkdtempSync(path.join(tmpdir(), "door-"));
    expect(chosenServer(data, "")).toBeUndefined();
    expect(chosenServer(data, ORIGIN)).toBe(ORIGIN);
    const file = path.join(data, "desktop.json");
    writeFileSync(file, '{"server":"other.example.com"}');
    expect(chosenServer(data, ORIGIN)).toBe("https://other.example.com");
    for (const wrong of ['{"server":"http://x.example"}', "{", "[]"]) {
      writeFileSync(file, wrong);
      expect(chosenServer(data, ORIGIN)).toBe(ORIGIN);
    }
  });

  it("is empty in this repository, and one the app wouldn't use stops the build", () => {
    expect(PRODUCT.server).toBe("");
    expect(parseProduct({ ...PRODUCT, server: ORIGIN }).server).toBe(ORIGIN);
    for (const wrong of ["http://popos.example.com", `${ORIGIN}/x`, 1]) {
      expect(() => parseProduct({ ...PRODUCT, server: wrong })).toThrow(
        /server must be/u
      );
    }
  });
});

describe("the first screen", () => {
  it("offers email first, with direct access to an independent server", async () => {
    const door = doorTo();
    expect(door.view()).toMatchObject({
      go: { do: "email" },
      host: "plik.chat",
    });
    expect(sent).toHaveLength(0);
    await door.act({ do: "elsewhere" });
    expect(door.view()).toMatchObject({ go: { do: "address" } });
    reply = () => [200, "<html>"];
    const other = await door.act({ address: "example.com", do: "address" });
    expect(other).toMatchObject({ go: { do: "address" } });
    expect(other.error).toMatch(/example\.com/u);
    reply = silent;
    const down = await door.act({ address: "example.com", do: "address" });
    expect(down.error).toMatch(/didn’t answer/u);
    reply = server();
    const here = await door.act({
      address: "popos.example.com",
      do: "address",
    });
    expect(here).toMatchObject({
      go: { do: "email" },
      host: "popos.example.com",
      title: "Sign in to Pomar",
    });
    expect(kept).toStrictEqual([]);
  });

  // The app updates by itself, so it can have a rule for names that the server
  // doesn't have yet.
  it("signs in to a server of ours whose name it doesn't show", async () => {
    reply = server({ hello: [200, { ...HELLO, name: "Pomar\u3164" }] });
    const door = doorTo();
    const here = await door.act({
      address: "popos.example.com",
      do: "address",
    });
    expect(here).toMatchObject({
      go: { do: "email" },
      host: "popos.example.com",
      title: "Sign in to Plik",
    });
    expect(here.error).toBeUndefined();
    const code = await door.act({ do: "email", email: "ana@example.com" });
    expect(code).toMatchObject({ go: { do: "code" } });
    await door.act({ code: "123456", do: "code" });
    expect(kept).toStrictEqual([[ORIGIN, KEY]]);
  });

  it("starts at the email when the app has an address, saying nothing to it before someone asks", async () => {
    const door = doorTo(ORIGIN);
    expect(door.view()).toMatchObject({
      go: { do: "email" },
      host: "popos.example.com",
      links: [{ do: "elsewhere" }],
    });
    expect(sent).toHaveLength(0);
    const moved = await door.act({ do: "elsewhere" });
    expect(moved.fields[0]).toMatchObject({
      name: "address",
      value: "popos.example.com",
    });
  });

  it("offers no email where the server sends none", async () => {
    reply = server({ hello: [200, { ...HELLO, email: false }] });
    const door = doorTo(ORIGIN);
    const view = await door.act({ do: "email", email: "ana@example.com" });
    expect(view.fields).toStrictEqual([]);
    expect(view.go).toBeUndefined();
    expect(view.text).toMatch(/invite/u);
  });

  it("asks for no code when this computer can't keep the key", async () => {
    canKeep = false;
    const door = doorTo(ORIGIN);
    const view = await door.act({ do: "email", email: "ana@example.com" });
    expect(view.error).toMatch(/kept safely/u);
    expect(sent).toHaveLength(0);
  });
});

async function atCode(more?: Parameters<typeof server>[0]): Promise<Door> {
  reply = server(more);
  const door = doorTo(ORIGIN);
  await door.act({ do: "email", email: " Ana@Example.com " });
  return door;
}

describe("the code", () => {
  it("signs in with the secret of this app's own request, which the page never sees", async () => {
    const door = await atCode();
    const view = door.view();
    expect(view).toMatchObject({ go: { do: "code" } });
    expect(view.links[0]?.after?.seconds).toBeGreaterThan(25);
    expect(JSON.stringify(view)).not.toContain(FLOW);
    const after = await door.act({ code: "123 456", do: "code" });
    expect(sent.at(-1)?.body).toMatchObject({
      code: "123 456",
      do: "code",
      flow: FLOW,
      name: "Mac",
      platform: "macos",
    });
    expect(kept).toStrictEqual([[ORIGIN, KEY]]);
    expect(JSON.stringify(after)).not.toContain(KEY);
    expect(after).toMatchObject({ go: { do: "email" } });
  });

  it("says how many tries are left, and goes back to the email when there are none", async () => {
    const door = await atCode({ code: [400, { error: "code", left: 2 }] });
    const wrong = await door.act({ code: "000000", do: "code" });
    expect(wrong).toMatchObject({ go: { do: "code" } });
    expect(wrong.error).toMatch(/2 tries/u);
    reply = server({ code: [400, { error: "code", left: 0 }] });
    const over = await door.act({ code: "000000", do: "code" });
    expect(over.fields[0]).toMatchObject({
      name: "email",
      value: "ana@example.com",
    });
    expect(kept).toStrictEqual([]);
  });

  it("says a code used or out of time no longer works, and goes back to the email", async () => {
    const door = await atCode({ code: [410, { error: "gone" }] });
    const over = await door.act({ code: "123456", do: "code" });
    expect(over.error).toBe("That code no longer works. Ask for another one.");
    expect(over.fields[0]).toMatchObject({
      name: "email",
      value: "ana@example.com",
    });
    expect(kept).toStrictEqual([]);
  });

  it("asks the name when an invite waits for the email", async () => {
    const join = { by: "Bia", name: "Ana", role: "member" };
    const door = await atCode({ code: [200, { flow: PROVEN, join }] });
    const view = await door.act({ code: "123456", do: "code" });
    expect(view).toMatchObject({ go: { do: "join" } });
    expect(view.text).toMatch(/Bia/u);
    await door.act({ about: "Vendas", do: "join", person: "Ana Prado" });
    expect(sent.at(-1)?.body).toMatchObject({
      about: "Vendas",
      do: "join",
      flow: PROVEN,
      person: "Ana Prado",
    });
    expect(kept).toStrictEqual([[ORIGIN, KEY]]);
  });

  it("says when to try again after too many requests", async () => {
    const door = await atCode({ email: [429, { retryIn: 300 }] });
    expect(door.view().error).toMatch(/5 minutes/u);
    expect(door.view()).toMatchObject({ go: { do: "email" } });
  });

  it("takes no key that doesn't read as one", async () => {
    const door = await atCode({ code: [200, { key: "a b; Domain=x" }] });
    const view = await door.act({ code: "123456", do: "code" });
    expect(view.error).toBeDefined();
    expect(kept).toStrictEqual([]);
  });
});

describe("an invite's link", () => {
  const CODE = "c".repeat(32);

  it("reads as one, from https or this computer only", () => {
    const link = inviteLink(ORIGIN, CODE) ?? "";
    expect(link).toMatch(/^popos:\/\/connect\?/u);
    expect(parsePairing(link)).toStrictEqual({ invite: CODE, origin: ORIGIN });
    expect(parsePairing(`${ORIGIN}/?invite=${CODE}`)).toStrictEqual({
      invite: CODE,
      origin: ORIGIN,
    });
    expect(inviteLink("http://popos.example.com", CODE)).toBeUndefined();
    expect(inviteLink(ORIGIN, "short")).toBeUndefined();
    expect(parsePairing(`http://popos.example.com/?invite=${CODE}`)).toBeNull();
    expect(
      parsePairing(`https://a@popos.example.com/?invite=${CODE}`)
    ).toBeNull();
  });

  it("spends nothing before the name, then brings the key", async () => {
    reply = server({ invite: [200, { by: "Bia", role: "member" }] });
    const door = doorTo();
    await door.openInvite(ORIGIN, CODE);
    expect(changes).toBe(1);
    expect(sent.map(({ method }) => method)).toStrictEqual(["GET"]);
    expect(door.view()).toMatchObject({
      go: { do: "join" },
      host: "popos.example.com",
    });
    reply = server({ "join-invite": [400, { error: "That name is taken" }] });
    const taken = await door.act({ do: "join", person: "Ana" });
    expect(taken.error).toBe("That name is taken");
    expect(taken.fields[0]?.value).toBe("Ana");
    reply = server();
    await door.act({ do: "join", person: "Ana Prado" });
    expect(sent.at(-1)?.body).toMatchObject({ code: CODE, name: "Ana Prado" });
    expect(kept).toStrictEqual([[ORIGIN, KEY]]);
  });

  it("says what they join as, in the server's words and the app's language", async () => {
    const joinsAs = "You join as a Member";
    reply = server({ invite: [200, { by: "Bia", joinsAs, role: "member" }] });
    const door = doorTo();
    await door.openInvite(ORIGIN, CODE);
    expect(door.view().text).toBe(`Bia invited you. ${joinsAs}`);
    const asked = new URL(sent[0]?.url ?? "").searchParams;
    expect(Object.fromEntries(asked)).toStrictEqual({
      invite: CODE,
      lang: "en",
    });
  });

  it("that no longer works says so on the first screen", async () => {
    const door = doorTo(ORIGIN);
    await door.openInvite(ORIGIN, CODE);
    expect(door.view()).toMatchObject({ go: { do: "email" } });
    expect(door.view().error).toMatch(/no longer works/u);
  });
});

// The server's answer to a yes whose invite stopped, and the one from before it
// said so.
const STOPPED = "Your invite isn’t valid anymore";
const stoppedJoin = { error: "join", message: STOPPED, stopped: true };

const asks = (): Sent[] => sent.filter(({ body }) => body.do === "email");

describe("the link for several people", () => {
  const CODE = "convite-de-varias-pessoas-0123456789";
  const joinsAs = "You join as a Member.";
  const shared = {
    by: "Bia",
    joinsAs,
    role: "member",
    shared: true,
  };
  const opened = async (
    more: Parameters<typeof server>[0] = {}
  ): Promise<Door> => {
    reply = server({ invite: [200, shared], ...more });
    const door = doorTo();
    await door.openInvite(ORIGIN, CODE);
    return door;
  };

  it("asks for the email first, then the code and the name", async () => {
    const door = await opened({
      code: [200, { flow: PROVEN, join: { by: "Bia", role: "member" } }],
    });
    expect(door.view()).toMatchObject({
      go: { do: "email" },
      host: "popos.example.com",
      text: `${joinsAs} Type your email to get a code and confirm that it’s you.`,
      title: "Bia invited you",
    });
    await door.act({ do: "email", email: "ana@example.com" });
    expect(asks().at(-1)?.body.invite).toBe(CODE);
    // Another code, and another address, are still by the same link.
    await door.act({ do: "resend" });
    expect(asks().at(-1)?.body).toMatchObject({ flow: FLOW, invite: CODE });
    await door.act({ do: "change" });
    expect(door.view().title).toBe("Bia invited you");
    await door.act({ do: "email", email: "ana.prado@example.com" });
    expect(asks().at(-1)?.body.invite).toBe(CODE);
    await door.act({ code: "123456", do: "code" });
    expect(door.view()).toMatchObject({ go: { do: "join" } });
    await door.act({ do: "join", person: "Ana Prado" });
    expect(kept).toStrictEqual([[ORIGIN, KEY]]);
    // The next one to sign in here isn't taken for someone with the link.
    await door.act({ address: "popos.example.com", do: "address" });
    await door.act({ do: "email", email: "ana@example.com" });
    expect(asks().at(-1)?.body.invite).toBeUndefined();
  });

  it("is left behind when the person goes to another server", async () => {
    const door = await opened();
    await door.act({ do: "elsewhere" });
    expect(JSON.stringify(door.view())).not.toContain("Bia");
    await door.act({ address: "other.example.com", do: "address" });
    expect(door.view().title).not.toBe("Bia invited you");
    await door.act({ do: "email", email: "ana@example.com" });
    expect(asks().at(-1)?.url).toContain("other.example.com");
    expect(asks().at(-1)?.body.invite).toBeUndefined();
    expect(sent.at(-1)?.url).not.toContain(CODE);
  });

  it.each(["email", "code"])(
    "turned off by the time of the %s says so, and still takes who has an account",
    async (what) => {
      const door = await opened({ [what]: [410, { error: "invite" }] });
      await door.act({ do: "email", email: "ana@example.com" });
      if (what === "code") {
        await door.act({ code: "123456", do: "code" });
      }
      expect(door.view()).toMatchObject({ go: { do: "email" } });
      expect(door.view().error).toMatch(/turned off/u);
      expect(JSON.stringify(door.view())).not.toContain(CODE);
      reply = server();
      await door.act({ do: "email", email: "ana@example.com" });
      expect(asks().at(-1)?.body.invite).toBeUndefined();
      expect(door.view()).toMatchObject({ go: { do: "code" } });
    }
  );

  it("that had already stopped says so as it opens, and not as one person's invite", async () => {
    const door = await opened({
      invite: [200, { owner: "Pomar", shared: true }],
    });
    expect(door.view().error).toMatch(/link.+turned off/u);
    expect(JSON.stringify(door.view())).not.toContain(CODE);
  });

  it("that stopped at the name says so, and leaves the name behind", async () => {
    const door = await opened({
      code: [200, { flow: PROVEN, join: { by: "Bia", role: "member" } }],
      join: [400, stoppedJoin],
    });
    await door.act({ do: "email", email: "ana@example.com" });
    await door.act({ code: "123456", do: "code" });
    await door.act({ do: "join", person: "Ana Prado" });
    expect(door.view()).toMatchObject({ go: { do: "email" } });
    expect(door.view().error).toMatch(/link.+turned off/u);
    expect(kept).toStrictEqual([]);
    reply = server();
    await door.act({ do: "email", email: "ana@example.com" });
    expect(asks().at(-1)?.body.invite).toBeUndefined();
  });

  it("goes by the words of a server that doesn't say the link stopped", async () => {
    const door = await opened({
      code: [200, { flow: PROVEN, join: { by: "Bia", role: "member" } }],
      join: [400, { error: "join", message: STOPPED }],
    });
    await door.act({ do: "email", email: "ana@example.com" });
    await door.act({ code: "123456", do: "code" });
    await door.act({ do: "join", person: "Ana Prado" });
    expect(door.view()).toMatchObject({ go: { do: "join" }, error: STOPPED });
  });
});

describe("one person's invite that asks for the code", () => {
  const CODE = "convite-de-uma-pessoa-0123456789";
  const FOR = "d•••@example.com";
  const joinsAs = "You join as a Member.";
  const NOT_YOURS =
    "If that address isn’t yours, ask whoever invited you for another invite.";
  const own = {
    by: "Bia",
    codeTo: FOR,
    joinsAs,
    name: "Duda",
    role: "member",
  };
  // The server says the address in part here too.
  const asked = { email: FOR, flow: FLOW, resendIn: 30 };
  const opened = async (
    more: Parameters<typeof server>[0] = {}
  ): Promise<Door> => {
    reply = server({ email: [200, asked], invite: [200, own], ...more });
    const door = doorTo();
    await door.openInvite(ORIGIN, CODE);
    return door;
  };

  it("sends the code where the invite says, then asks the name", async () => {
    const door = await opened({
      code: [
        200,
        { flow: PROVEN, join: { by: "Bia", name: "Duda", role: "member" } },
      ],
    });
    // Nothing goes anywhere until they ask, and there is no address to type.
    expect(asks()).toHaveLength(0);
    expect(door.view()).toMatchObject({
      fields: [],
      go: { do: "email", label: "Send code" },
      links: [{ do: "elsewhere" }],
      text: `${joinsAs} We’ll send a code to ${FOR} to confirm that it’s you. ${NOT_YOURS}`,
      title: "Bia invited you",
    });
    await door.act({ do: "email" });
    expect(asks().at(-1)?.body).toMatchObject({ invite: CODE });
    expect(asks().at(-1)?.body).not.toHaveProperty("email");
    expect(door.view()).toMatchObject({
      go: { do: "code" },
      links: [{ do: "resend" }, { do: "elsewhere" }],
    });
    expect(door.view().text).toContain(FOR);
    expect(door.view().text).toContain(NOT_YOURS);
    await door.act({ do: "resend" });
    expect(asks().at(-1)?.body).toMatchObject({ flow: FLOW, invite: CODE });
    expect(asks().at(-1)?.body).not.toHaveProperty("email");
    await door.act({ code: "123456", do: "code" });
    expect(door.view()).toMatchObject({
      fields: [{ name: "person", value: "Duda" }, { name: "about" }],
      go: { do: "join" },
      links: [{ do: "elsewhere" }],
    });
    await door.act({ do: "join", person: "Duda Reis" });
    expect(kept).toStrictEqual([[ORIGIN, KEY]]);
  });

  it.each(["email", "code"])(
    "that stopped by the time of the %s says so, and tells nothing of it",
    async (what) => {
      const door = await opened({ [what]: [410, { error: "invite" }] });
      await door.act({ do: "email" });
      if (what === "code") {
        await door.act({ code: "123456", do: "code" });
      }
      const view = door.view();
      expect(view).toMatchObject({
        fields: [{ name: "email", value: "" }],
        go: { do: "email" },
      });
      expect(view.error).toMatch(/already used.+cancelled/u);
      expect(JSON.stringify(view)).not.toContain(FOR);
    }
  );

  it("says so before anything is asked where no code can go", async () => {
    const door = await opened({ invite: [200, { ...own, noCode: true }] });
    expect(door.view()).toMatchObject({
      fields: [],
      links: [{ do: "elsewhere" }],
      text: "It asks for a code by email, and this server isn’t sending email. Ask whoever invited you for another invite.",
      title: "This invite can’t be accepted right now",
    });
    expect(door.view()).not.toHaveProperty("go");
    expect(asks()).toHaveLength(0);
    // Opened again once email is back, it asks.
    reply = server({ email: [200, asked], invite: [200, own] });
    await door.openInvite(ORIGIN, CODE);
    expect(door.view()).toMatchObject({ go: { do: "email" } });
  });

  it.each(["email", "code", "join"])(
    "says so when email stops by the time of the %s",
    async (what) => {
      const door = await opened({
        code: [200, { flow: PROVEN, join: { by: "Bia", role: "member" } }],
        [what]: [503, { error: "no-email" }],
      });
      await door.act({ do: "email" });
      await door.act({ code: "123456", do: "code" });
      await door.act({ do: "join", person: "Duda Reis" });
      expect(door.view()).toMatchObject({
        fields: [],
        title: "This invite can’t be accepted right now",
      });
      expect(door.view()).not.toHaveProperty("go");
      expect(kept).toHaveLength(0);
    }
  );

  it("that stopped at the name says so with its own words", async () => {
    const door = await opened({
      code: [200, { flow: PROVEN, join: { by: "Bia", role: "member" } }],
      join: [400, stoppedJoin],
    });
    await door.act({ do: "email" });
    await door.act({ code: "123456", do: "code" });
    await door.act({ do: "join", person: "Duda Reis" });
    expect(door.view()).toMatchObject({ go: { do: "email" } });
    expect(door.view().error).toMatch(/already used.+cancelled/u);
    expect(JSON.stringify(door.view())).not.toContain(FOR);
  });

  it("stays where it was when the server doesn't answer, and tries again", async () => {
    const door = await opened();
    reply = silent;
    await door.act({ do: "email" });
    expect(door.view()).toMatchObject({ fields: [], go: { do: "email" } });
    expect(door.view().error).toMatch(/didn.t answer/u);
    reply = server({ email: [200, asked] });
    await door.act({ do: "email" });
    expect(asks().at(-1)?.body.invite).toBe(CODE);
    expect(door.view()).toMatchObject({ go: { do: "code" } });
  });
});
