import { describe, expect, it } from "vitest";

import type { Http, HttpRequest } from "../Http";
import { serverJoinDoor } from "../JoinDoor";
import { Pairing } from "../Pairing";

const ORIGIN = "https://ana.example.com";
const LINK = "AbCdEfGhIjKlMnOpQrStUv";
const FLOW = "s".repeat(43);
const KEY = "p_abcdefghijklmnopqrstuvwxyz";
const said = { by: "Ana", joinsAs: "You join as a Member.", role: "member" };
const invited = new Pairing.Invited("Ana", "You join as a Member.", null);

/** The door, and what it sent, of a server that answers this. */
const door = (status: number, body: object | string | null) => {
  const sent: HttpRequest[] = [];
  const http: Http = {
    request: async (request) => {
      sent.push(request);
      if (body === null) {
        throw new Error("no answer");
      }
      const text = typeof body === "string" ? body : JSON.stringify(body);
      return { bytes: new Uint8Array(), status, text };
    },
    stream: () => Promise.reject(new Error("no stream")),
  };
  const phone = { device: "Pixel 8", lang: () => "en" };
  return { at: serverJoinDoor(ORIGIN, LINK, phone, http), sent };
};
const bodyOf = (request: HttpRequest | undefined): unknown =>
  JSON.parse(String(request?.body));

describe("what the app says at the door", () => {
  it("reads the invite in the app's language", async () => {
    const { at, sent } = door(200, { ...said, owner: "Ana", shared: true });
    await expect(at.read()).resolves.toStrictEqual(
      new Pairing.InviteInfo("Ana", null, invited)
    );
    expect(sent[0]?.url).toBe(`${ORIGIN}/?invite=${LINK}&lang=en`);
  });

  it("sends each step with what the server gave", async () => {
    const { at, sent } = door(500, "");
    await at.ask("rui@example.com", null);
    await at.ask("rui@example.com", FLOW);
    await at.ask(null, null);
    await at.ask(null, FLOW);
    await at.askMember("rui@example.com", null);
    await at.askMember("rui@example.com", FLOW);
    await at.use(FLOW, "123456");
    await at.join(FLOW, "Rui");
    const all = { lang: "en", platform: "android" };
    const email = { do: "email", email: "rui@example.com", invite: LINK };
    expect(sent.map(bodyOf)).toStrictEqual([
      { ...all, ...email },
      { ...all, ...email, flow: FLOW },
      { ...all, do: "email", invite: LINK },
      { ...all, do: "email", flow: FLOW, invite: LINK },
      { ...all, do: "email", email: "rui@example.com" },
      { ...all, do: "email", email: "rui@example.com", flow: FLOW },
      { ...all, code: "123456", do: "code", flow: FLOW, name: "Pixel 8" },
      { ...all, do: "join", flow: FLOW, name: "Pixel 8", person: "Rui" },
    ]);
    expect(
      sent.every(
        ({ method, timeout, url }) =>
          method === "POST" &&
          url === `${ORIGIN}/sign-in` &&
          timeout !== undefined
      )
    ).toBe(true);
  });
});

describe("what it takes from the answers", () => {
  it.each([
    [{ owner: "Ana", shared: true }, "stopped", null],
    [{ owner: "Ana", role: "member" }, null, null],
    // An invite for one that was used, cancelled or is past its time.
    [{ owner: "Ana" }, null, "stopped"],
    [{ codeTo: "r•••@example.com", owner: "Ana" }, null, "stopped"],
    // It asks for a code, and the server sends no email now.
    [{ ...said, noCode: true, owner: "Ana", shared: true }, "no-code", null],
    [
      { ...said, codeTo: "r•••@example.com", noCode: true, owner: "Ana" },
      null,
      "no-code",
    ],
    // One that is over waits for nothing.
    [{ noCode: true, owner: "Ana", shared: true }, "stopped", null],
    [{ noCode: true, owner: "Ana" }, null, "stopped"],
    // One that asks for no code needs no email.
    [{ noCode: true, owner: "Ana", role: "member" }, null, null],
  ] as const)("of the link: %o", async (body, shared, own) => {
    const info = await door(200, body).at.read();
    expect(info).toStrictEqual(
      new Pairing.InviteInfo("Ana", null, shared, own)
    );
  });

  it("of an invite for one that asks for the code: where it goes, and what it says", async () => {
    const codeTo = "r•••@example.com";
    const body = { ...said, codeTo, name: "Rui", owner: "Ana" };
    const own = {
      codeTo,
      invited: new Pairing.Invited("Ana", "You join as a Member.", "Rui"),
    };
    await expect(door(200, body).at.read()).resolves.toStrictEqual(
      new Pairing.InviteInfo("Ana", "Rui", null, own)
    );
  });

  it.each([undefined, false, null, "true", 1])(
    "of a server that doesn't say that no code can go, the same as before: %o",
    async (noCode) => {
      const codeTo = "r•••@example.com";
      const own = { ...said, codeTo, noCode, owner: "Ana" };
      await expect(door(200, own).at.read()).resolves.toStrictEqual(
        new Pairing.InviteInfo("Ana", null, null, { codeTo, invited })
      );
      const shared = { ...said, noCode, owner: "Ana", shared: true };
      await expect(door(200, shared).at.read()).resolves.toStrictEqual(
        new Pairing.InviteInfo("Ana", null, invited)
      );
    }
  );

  it.each([{ codeTo: "" }, { codeTo: 7 }, { codeTo: null }])(
    "of an invite with no address to send to, only a name: %o",
    async (codeTo) => {
      const body = { owner: "Ana", role: "member", ...codeTo };
      await expect(door(200, body).at.read()).resolves.toStrictEqual(
        new Pairing.InviteInfo("Ana", null)
      );
    }
  );

  it("no one knows which link it is when the server didn't answer", async () => {
    await expect(door(200, null).at.read()).resolves.toBeNull();
    await expect(door(502, "").at.read()).resolves.toBeNull();
    await expect(door(429, {}).at.read()).resolves.toBe("too-many");
  });

  // The page of a hotel's Wi-Fi, or of anything that isn't a Tucano.
  it.each([
    [200, "<html>"],
    [200, ""],
    [200, []],
    [200, {}],
    [200, { ok: true }],
    [200, { owner: null, role: "member" }],
    [200, { owner: 7, shared: true }],
    [404, { owner: "Ana", role: "member" }],
    [404, "<html>"],
  ])(
    "takes no invite from an answer that isn't one: %i %o",
    async (status, body) => {
      await expect(door(status, body).at.read()).resolves.toBeNull();
    }
  );

  it.each([400, 403, 410])(
    "a page isn't a no to the name: %i",
    async (status) => {
      await expect(door(status, "<html>").at.joinOne("Rui")).rejects.toThrow(
        Pairing.RedeemError.Unreachable
      );
      await expect(door(410, {}).at.joinOne("Rui")).rejects.toThrow(
        Pairing.RedeemError.Refused
      );
    }
  );

  it.each([
    [
      200,
      { flow: FLOW, resendIn: 30 },
      { flow: FLOW, resendIn: 30, status: "sent" },
    ],
    [200, { resendIn: 12 }, { flow: null, resendIn: 12, status: "sent" }],
    [400, { error: "email" }, { status: "bad-email" }],
    [410, { error: "invite" }, { status: "closed" }],
    [
      429,
      { error: "limited", retryIn: 90 },
      { retryIn: 90, status: "limited" },
    ],
    [429, "", { status: "too-many" }],
    [503, { error: "no-email" }, { status: "no-email" }],
    [503, "", { status: "unreachable" }],
    [200, null, { status: "unreachable" }],
    [200, "<html>", { status: "unreachable" }],
    [200, { ok: true }, { status: "unreachable" }],
    [200, { flow: FLOW, resendIn: "30" }, { status: "unreachable" }],
    [410, "<html>", { status: "unreachable" }],
  ])("of the email: %i %o", async (status, body, asked) => {
    const answer = await door(status, body).at.ask("rui@example.com", null);
    expect(answer).toStrictEqual(asked);
  });

  it.each([
    [200, { key: KEY }, { key: KEY, status: "in" }],
    [
      200,
      { flow: `${FLOW}mark`, join: said },
      { flow: `${FLOW}mark`, invited, status: "join" },
    ],
    [400, { error: "code", left: 3 }, { left: 3, status: "wrong" }],
    [410, { error: "gone" }, { status: "gone" }],
    [410, { error: "invite" }, { status: "closed" }],
    [429, "", { status: "too-many" }],
    [503, { error: "no-email" }, { status: "no-email" }],
    [503, "", { status: "unreachable" }],
    [503, { error: "other" }, { status: "unreachable" }],
    [500, { error: "code?" }, { status: "unreachable" }],
    [200, { key: "short" }, { status: "unreachable" }],
    [200, null, { status: "unreachable" }],
    [200, "<html>", { status: "unreachable" }],
  ])("of the code: %i %o", async (status, body, used) => {
    const answer = await door(status, body).at.use(FLOW, "123456");
    expect(answer).toStrictEqual(used);
  });

  it.each([
    [200, { key: KEY }, { key: KEY, status: "in" }],
    [
      400,
      { error: "changed", flow: `${FLOW}new`, join: said, message: "Update." },
      { flow: `${FLOW}new`, invited, status: "changed" },
    ],
    [
      400,
      { error: "join", message: "That name is taken." },
      { status: "refused", why: "That name is taken." },
    ],
    [429, "", { status: "too-many" }],
    [503, { error: "no-email" }, { status: "no-email" }],
    [503, "", { status: "unreachable" }],
    [503, { error: "other" }, { status: "unreachable" }],
    [500, "", { status: "unreachable" }],
    [200, null, { status: "unreachable" }],
    [400, "<html>", { status: "unreachable" }],
  ])("of the yes: %i %o", async (status, body, joined) => {
    const answer = await door(status, body).at.join(FLOW, "Rui");
    expect(answer).toStrictEqual(joined);
  });
});
