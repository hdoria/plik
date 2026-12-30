import { describe, expect, it } from "vitest";

import { CloudSignIn } from "../CloudSignIn";
import type { Http, HttpRequest } from "../Http";
import { Pin } from "../Pin";

const URL = "https://plik.chat/sign-in";
const info = { server: "popos", name: "Plik", email: true, cloud: true };
const email = "a@example.org";
const flow = "a".repeat(43);
const selection = "b".repeat(43);
const ticket = "c".repeat(43);
const key = "p_" + "d".repeat(43);
const sent = { email, flow, expiresIn: 600, resendIn: 60 };
const west = {
  id: "west",
  name: "West",
  origin: "https://west.plik.chat",
  role: "owner",
};
const east = {
  id: "e",
  name: "East",
  origin: "https://e.plik.chat",
  role: "member",
};
const single = { selection, spaces: [west] };
const both = { selection, spaces: [west, east] };

function phone(...responses: unknown[]) {
  const calls: HttpRequest[] = [];
  const saved = new Map<string, string>();
  const opened: string[] = [];
  const state = { now: 0, canSave: true, onRequest: (_n: number) => {} };
  const http: Http = {
    request: async (req) => {
      calls.push(req);
      state.onRequest(calls.length);
      const response = responses.shift();
      if (!response) throw new Error("lost");
      const [status, body] = Array.isArray(response)
        ? response
        : [200, response];
      return {
        status,
        text: JSON.stringify(body),
        type: "application/json; charset=utf-8",
        bytes: new Uint8Array(),
      };
    },
    stream: () => Promise.reject(new Error("no stream")),
  };
  const desk = new CloudSignIn(
    {
      device: "Phone",
      lang: () => "en",
      saved: (origin) => saved.has(origin),
      save: (space, credential) => {
        if (!state.canSave) return false;
        saved.set(space.origin, credential);
        return true;
      },
      open: (origin) => {
        opened.push(origin);
      },
    },
    () => {},
    http,
    () => state.now
  );
  const login = async () => {
    await desk.sendCode(" A@EXAMPLE.ORG ");
    await desk.enter("123-456");
  };
  return { desk, calls, saved, opened, state, login };
}

describe("Cloud sign-in", () => {
  it("opens the only space, separating the proof from the ticket", async () => {
    const { login, calls, saved, opened } = phone(
      info,
      sent,
      single,
      { ticket },
      { key }
    );
    await login();
    expect(calls.map((r) => r.url)).toEqual([
      URL,
      URL,
      URL,
      URL,
      west.origin + "/cloud/enter",
    ]);
    expect(calls.map((r) => r.method)).toEqual([
      "GET",
      "POST",
      "POST",
      "POST",
      "POST",
    ]);
    for (const request of calls) {
      expect(request).toMatchObject({
        redirect: "manual",
        credentials: "omit",
        timeout: 20_000,
        headers: { Accept: "application/json" },
      });
    }
    expect(calls.slice(1).map((r) => JSON.parse(String(r.body)))).toEqual([
      { do: "email", email, lang: "en", platform: "android" },
      {
        do: "code",
        code: "123456",
        flow,
        lang: "en",
        platform: "android",
      },
      { do: "space", id: "west", selection },
      { ticket, name: "Phone", platform: "android" },
    ]);
    expect(saved.get(west.origin)).toBe(key);
    expect(opened).toEqual([west.origin]);
  });

  it("waits for an explicit choice and allows adding another before opening one", async () => {
    const { login, desk, calls, saved, opened } = phone(
      info,
      sent,
      both,
      { ticket },
      { key },
      { ticket },
      { key }
    );
    await login();
    expect(desk.spaces.map((s) => s.name)).toEqual(["West", "East"]);
    await desk.choose("missing");
    expect(calls).toHaveLength(3);
    await desk.choose("e", false);
    expect(opened).toEqual([]);
    await desk.choose("west");
    expect([...saved.keys()]).toEqual([east.origin, west.origin]);
    expect(opened).toEqual([west.origin]);
    expect(calls).toHaveLength(7);
  });

  it("leaves a previously saved account alone unless explicitly opened", async () => {
    const { login, desk, calls, saved, opened } = phone(info, sent, single);
    saved.set(west.origin, "other");
    await login();
    expect(opened).toEqual([]);
    await desk.choose("west");
    expect(calls).toHaveLength(3);
    expect(saved.get(west.origin)).toBe("other");
    expect(opened).toEqual([west.origin]);
  });

  it.each([
    { ...west, origin: "https://west.plik.chat.evil.org" },
    { ...west, origin: "https://west.plik.chat:443" },
    { ...west, origin: "https://west.plik.chat/" },
    { ...west, origin: "https://e.plik.chat" },
    { ...west, id: "a.b", origin: "https://a.b.plik.chat" },
    { ...west, id: "-a", origin: "https://-a.plik.chat" },
    { ...west, id: "A", origin: "https://A.plik.chat" },
    { ...west, name: "\u202eTurn" },
    { ...west, role: "root" },
    east,
  ])(
    "rejects the entire offer if any space is invalid or repeated",
    async (invalid) => {
      const { login, desk, calls } = phone(info, sent, {
        selection,
        spaces: [east, invalid],
      });
      await login();
      expect(desk.spaces).toEqual([]);
      expect(calls).toHaveLength(3);
    }
  );

  it("does not send an address to an unrelated door or a pinned certificate", async () => {
    const { desk, calls } = phone({ ...info, cloud: false });
    await desk.sendCode("not-an-address");
    expect(calls).toHaveLength(0);
    await desk.sendCode(email);
    expect(calls).toHaveLength(1);
    Pin.register("https://plik.chat", flow);
    try {
      await desk.sendCode(email);
      expect(calls).toHaveLength(1);
    } finally {
      Pin.register("https://plik.chat", null);
    }
  });

  it.each([
    [info, { ...sent, flow: "bad" }],
    [info, { ...sent, email: "other@example.org" }],
    [info, sent, { selection: "bad", spaces: [west] }],
    [info, sent, { selection, spaces: [] }],
    [info, sent, single, { ticket: "bad" }, { key }],
    [info, sent, single, { ticket }, { key: key + "\n" }],
    [info, sent, single, { ticket }, [307, { key }]],
    [info, sent, single, [410, { error: "gone" }]],
    [info, sent, single, { ticket }, [503, { error: "private" }]],
    [info, sent, single, { ticket }, null],
  ])("fails closed and never repeats a spent request", async (...responses) => {
    const { login, desk, saved, opened, calls } = phone(...responses);
    await login();
    expect(desk.step).toBe("email");
    expect(JSON.stringify(desk.problem)).not.toContain("private");
    await desk.choose("west");
    expect(saved.size).toBe(0);
    expect(opened).toEqual([]);
    expect(calls.length).toBeLessThanOrEqual(responses.length);
  });

  it("honors resend, attempts and expiry without changing the address", async () => {
    const { desk, calls, state } = phone(
      info,
      sent,
      sent,
      [400, { error: "code", left: 2 }],
      [429, { error: "limited", retryIn: 90 }],
      [410, {}]
    );
    await Promise.all([desk.sendCode(email), desk.sendCode(email)]);
    await desk.resend();
    await desk.enter("123");
    expect(calls).toHaveLength(2);
    state.now += 60_000;
    await desk.resend();
    expect(JSON.parse(String(calls[2]?.body))).toMatchObject({ flow, email });
    await desk.enter("123456");
    expect(desk.problem).toEqual({ kind: "wrong", left: 2 });
    await desk.enter("123456");
    expect(desk.problem).toEqual({ kind: "limited", minutes: 2 });
    await desk.enter("123456");
    expect(desk.problem).toBe("expired");
    expect(desk.step).toBe("email");
  });

  it("erases the selection after ten minutes", async () => {
    const { desk, state, calls, login } = phone(info, sent, both);
    await login();
    state.now += 600_000;
    await desk.choose("west");
    expect(desk.problem).toBe("expired");
    expect(desk.spaces).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it.each([1, 2, 3, 4, 5])(
    "ignores answers after leaving at step %i",
    async (n) => {
      const { desk, state, calls, login, opened, saved } = phone(
        info,
        sent,
        single,
        { ticket },
        { key }
      );
      state.onRequest = (i) => {
        if (i === n) desk.close();
      };
      await login();
      expect(calls).toHaveLength(n === 5 ? 6 : n);
      if (n === 5) expect(calls.at(-1)?.url).toBe(west.origin + "/sign-out");
      expect(opened).toEqual([]);
      expect(saved.size).toBe(0);
      expect(desk.email).toBe("");
      expect(desk.spaces).toEqual([]);
      expect(desk.problem).toBeNull();
    }
  );

  it("ends an unkept key at the right origin, even if sign-out fails", async () => {
    const { desk, state, login, opened, calls } = phone(
      info,
      sent,
      single,
      { ticket },
      { key }
    );
    state.canSave = false;
    await login();
    expect(desk.problem).toBe("storage");
    expect(calls.at(-1)).toMatchObject({
      url: west.origin + "/sign-out",
      method: "POST",
      redirect: "manual",
      credentials: "omit",
      timeout: 5000,
      headers: { Cookie: "tucano=" + key },
    });
    expect(opened).toEqual([]);
  });

  it("revokes a new key when an existing account wins the race", async () => {
    const { login, calls, saved, state, opened } = phone(
      info,
      sent,
      single,
      { ticket },
      { key },
      [204, {}]
    );
    state.onRequest = (n) => {
      if (n === 5) saved.set(west.origin, "prior");
    };
    await login();
    expect(opened).toEqual([]);
    expect(saved.get(west.origin)).toBe("prior");
    expect(calls.at(-1)?.url).toBe(west.origin + "/sign-out");
  });

  it("keeps the remaining choices with their original expiry after a failed exchange", async () => {
    const { login, calls, desk, state, opened } = phone(
      info,
      sent,
      both,
      { ticket },
      [503, {}],
      { ticket },
      { key }
    );
    await login();
    const deadline = desk.expiresAt;
    state.now += 30000;
    await desk.choose("west");
    expect(desk.spaces.map((s) => s.id)).toEqual(["e"]);
    expect(desk.expiresAt).toBe(deadline);
    await desk.choose("west");
    expect(calls).toHaveLength(5);
    await desk.choose("e");
    expect(opened).toEqual([east.origin]);
  });
});
