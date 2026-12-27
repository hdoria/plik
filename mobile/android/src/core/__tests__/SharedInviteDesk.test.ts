import { beforeEach, describe, expect, test } from "vitest";

import { InviteDraft, InviteRights, InviteTeam } from "../Invites";
import { Agent, type JSON as Json } from "../Models";
import { SharedInviteDesk } from "../SharedInviteDesk";

const code = "AbCdEfGhIjKlMnOpQrStUv";
const origin = "https://ana.example.com";
const permissions = ["invite_members"];
const owner = new InviteRights({ permissions, role: "owner" });
const admin = new InviteRights({ permissions, role: "admin" });
const member = new InviteRights({ permissions, role: "member" });
const here = {
  agents: [new Agent({ id: "a1", name: "Lia" })],
  channels: [],
  teams: InviteTeam.list([{ id: "t1", name: "Vendas", right: "edit" }]),
};
const link = (id: string, more: Record<string, Json> = {}): Json => ({
  createdAt: 1,
  createdBy: "p1",
  expiresAt: 9,
  id,
  joined: 2,
  picked: true,
  status: "open",
  teams: ["Vendas"],
  ...more,
});
const none: Json = { available: true };
const has = (id: string): Json => ({ available: true, link: link(id) });
/** What the Store throws (Refusal): the server's no, or no answer at all. */
const no = (offline: boolean, why: string | null = null) =>
  Object.assign(new Error("não"), { code: why, offline });

/** A server whose answers wait until the test gives them. */
class Server {
  readonly asked: {
    fail: (e: Error) => void;
    method: string;
    ok: (v: Json) => void;
    params: Record<string, Json>;
  }[] = [];

  request(method: string, params: Record<string, Json>): Promise<Json | null> {
    return new Promise((ok, fail) => {
      this.asked.push({ fail, method, ok, params });
    });
  }

  get methods(): string[] {
    return this.asked.map((a) => a.method);
  }

  last(method: string) {
    const found = this.asked.findLast((a) => a.method === method);
    if (!found) {
      throw new Error(`never asked: ${method}`);
    }
    return found;
  }
}
const settled = () =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

let server: Server;
let desk: SharedInviteDesk;
/** The desk of the owner, who read this. */
const opened = async (state: Json, rights = owner): Promise<void> => {
  desk.follow(rights);
  const reading = desk.read();
  server.last("sharedInvite").ok(state);
  await reading;
};

beforeEach(() => {
  server = new Server();
  desk = new SharedInviteDesk(server, origin);
});

describe("what became of the link", () => {
  test("who made it, until when, how many came in, and why one stopped", async () => {
    await opened(has("l1"), admin);
    expect(desk.state?.link).toMatchObject({
      createdBy: "p1",
      expiresAt: 9,
      id: "l1",
      joined: 2,
      picked: true,
      status: "open",
      teams: ["Vendas"],
    });
    const ends = ["maker", "person-gone", "restored", "off", "replaced"];
    const told: unknown[] = [];
    for (const why of ends) {
      const reading = desk.read();
      server
        .last("sharedInvite")
        .ok({ available: true, ended: { at: 1, why } });
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await reading;
      told.push(desk.state?.ended);
    }
    expect(told).toEqual(["maker", "person-gone", "restored", null, null]);
  });

  test("a status this app doesn't know is not one that lets people in", async () => {
    await opened({ available: true, link: link("l1", { status: "paused" }) });
    expect(desk.state?.link?.status).toBe("stale");
  });

  test("nobody but the owner and administrators asks", async () => {
    await desk.read();
    for (const rights of [null, member, new InviteRights({ role: "admin" })]) {
      desk.follow(rights);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await desk.read();
    }
    expect(server.asked).toEqual([]);
  });

  test("the same rights again ask for no other drawing", async () => {
    let drawn = 0;
    desk = new SharedInviteDesk(server, origin, () => {
      drawn += 1;
    });
    await opened(none);
    const before = drawn;
    desk.follow(owner.within(false));
    expect(drawn).toBe(before);
    desk.follow(member);
    expect(drawn).toBe(before + 1);
  });

  test("of two readings, the one from before the news is left", async () => {
    desk.follow(owner);
    const reading = desk.read();
    void desk.read();
    server.asked[0]?.ok(has("old"));
    await settled();
    expect(desk.state).toBeNull();
    server.asked[1]?.ok(has("new"));
    await reading;
    expect(desk.state?.link?.id).toBe("new");
    expect(server.asked).toHaveLength(2);
  });

  test("an answer that never came keeps what was read, and the server's no doesn't", async () => {
    await opened(has("l1"));
    for (const [offline, why, kept] of [
      [true, null, "l1"],
      [false, "failed", "l1"],
      [false, null, undefined],
    ] as const) {
      const reading = desk.read();
      server.last("sharedInvite").fail(no(offline, why));
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await reading;
      expect([desk.lost, desk.state?.link?.id]).toEqual([true, kept]);
    }
  });
});

describe("making one", () => {
  const picked = new InviteDraft({
    about: "Vende",
    agents: ["a1"],
    email: "lia@example.com",
    name: "Lia",
    role: "admin",
    teams: ["t1"],
  });
  const make = (draft = picked) =>
    desk.make(draft, owner, owner, here, desk.state?.link ?? null);

  test("only members come by it, with the choices and the link on screen, and two taps make one", async () => {
    await opened(has("l1"));
    const making = make();
    expect(desk.sending).toBeTruthy();
    expect(await make()).toBeNull();
    expect(server.last("createSharedInvite").params).toEqual({
      access: { agents: ["a1"], channels: [], mode: "picked", sectors: [] },
      replaces: "l1",
      teams: ["t1"],
    });
    server.last("createSharedInvite").ok({ code, expiresAt: 9, id: "l2" });
    const made = await making;
    expect(made?.link).toBe(`${origin}/?invite=${code}`);
    expect(made?.summary).toEqual({
      about: "",
      role: "member",
      sees: "picked",
      teams: ["Vendas"],
    });
    expect(desk.face).toBe(made);
    // The code is in no log.
    expect(JSON.stringify([made, desk])).not.toContain(code);
    expect(await make()).toBeNull();
    expect(
      server.methods.filter((m) => m === "createSharedInvite")
    ).toHaveLength(1);
  });

  test("with none on screen it says so, and all is said as all", async () => {
    await opened(none);
    void make(new InviteDraft({ seesAll: true }));
    expect(server.last("createSharedInvite").params).toEqual({
      access: { agents: [], channels: [], mode: "all", sectors: [] },
    });
  });

  test("nothing goes up on a guess", async () => {
    const draft = new InviteDraft();
    const why = (d = draft, was = owner, now: InviteRights | null = owner) =>
      desk.blocked(d, was, now, here);
    desk.follow(owner);
    expect(why()).toBe("unread");
    expect(await make()).toBeNull();
    await opened({ available: false });
    expect(why()).toBe("mail");
    expect(await make()).toBeNull();
    await opened(none);
    expect(why()).toBeNull();
    for (const now of [null, admin, member, owner.within(true)]) {
      expect(why(draft, owner, now)).toBe("rights");
    }
    expect(why(draft, member, member)).toBe("rights");
    expect(why(new InviteDraft({ agents: ["gone"] }))).toBe("choices");
    // An administrator's invite has nothing to pick, but this one is for members.
    const gone = new InviteDraft({ agents: ["gone"], role: "admin" });
    expect(why(gone)).toBe("choices");
    expect(await make(gone)).toBeNull();
    expect(server.methods).not.toContain("createSharedInvite");
  });

  test("another link by now is shown before a yes replaces it", async () => {
    await opened(has("l1"));
    const making = make();
    server.last("createSharedInvite").fail(no(false, "changed"));
    await settled();
    // Until the one of now is on screen, nothing else goes.
    expect(desk.sending).toBeTruthy();
    server.last("sharedInvite").ok(has("l2"));
    await expect(making).rejects.toThrow("não");
    expect([desk.sending, desk.unsure, desk.state?.link?.id]).toEqual([
      false,
      false,
      "l2",
    ]);
    void make();
    expect(server.last("createSharedInvite").params).toMatchObject({
      replaces: "l2",
    });
  });

  test.each<[string, Error]>([
    ["an answer that never came", no(true)],
    ["a server that failed", no(false, "failed")],
  ])("%s is not a no: the link may be there", async (_, doubt) => {
    await opened(none);
    const making = make();
    server.last("createSharedInvite").fail(doubt);
    await settled();
    server.last("sharedInvite").ok(has("l2"));
    expect(await making).toBeNull();
    expect([desk.sending, desk.unsure, desk.state?.link?.id]).toEqual([
      false,
      true,
      "l2",
    ]);
    // Its code is lost: another takes its place, and the doubt goes.
    const again = make();
    expect(desk.unsure).toBeFalsy();
    server.last("createSharedInvite").ok({ code, id: "l3" });
    expect((await again)?.link).toContain(code);
  });

  test("a no is a no", async () => {
    await opened(none);
    const making = make();
    server.last("createSharedInvite").fail(no(false, "not-allowed"));
    await settled();
    server.last("sharedInvite").ok(none);
    await expect(making).rejects.toThrow("não");
    expect(desk.unsure).toBeFalsy();
  });

  test("out of the right to make it, the link goes and doesn't come back", async () => {
    await opened(none);
    const making = make();
    server.last("createSharedInvite").ok({ code, id: "l2" });
    await making;
    desk.follow(null);
    expect(desk.face).toBe("waiting");
    desk.follow(owner);
    expect(desk.face).toHaveProperty("link");
    desk.follow(member);
    expect([desk.face, desk.state]).toEqual(["taken", null]);
    desk.follow(owner);
    expect(desk.face).toBe("taken");
  });

  test("a link that comes when the right is gone is never shown", async () => {
    await opened(none);
    const making = make();
    desk.follow(member);
    server.last("createSharedInvite").ok({ code, id: "l2" });
    expect(await making).toBeNull();
    expect(desk.face).toBe("taken");
  });

  test("signed out, nothing stays, and what was on its way is no one's", async () => {
    await opened(has("l1"));
    const making = make();
    const reading = desk.read();
    desk.close();
    server.last("createSharedInvite").ok({ code, id: "l2" });
    server.last("sharedInvite").ok(has("l2"));
    expect(await making).toBeNull();
    await reading;
    expect([desk.state, desk.face, desk.sending, desk.unsure]).toEqual([
      null,
      "form",
      false,
      false,
    ]);
  });
});

describe("turning it off", () => {
  const off = async (
    answer: (asked: Server) => void,
    after: Json | Error
  ): Promise<string | null> => {
    const { link: on } = desk.state!;
    const turning = desk.turnOff(on!);
    expect(desk.closing).toBeTruthy();
    // A second tap asks nothing.
    await desk.turnOff(on!);
    answer(server);
    await settled();
    const { fail, ok } = server.last("sharedInvite");
    if (after instanceof Error) {
      fail(after);
    } else {
      ok(after);
    }
    return await turning;
  };
  const closed = (s: Server) => s.last("closeSharedInvite");
  const asked = () =>
    server.asked
      .filter((a) => a.method === "closeSharedInvite")
      .map((a) => a.params);

  beforeEach(() => opened(has("l1")));

  test("the one on screen, once, and it is read again", async () => {
    await expect(off((s) => closed(s).ok(null), none)).resolves.toBe("done");
    expect(asked()).toEqual([{ id: "l1" }]);
    expect([desk.state?.link, desk.closing]).toEqual([null, false]);
  });

  test("turned off is off, even when it can't be read again", async () => {
    await off((s) => closed(s).ok(null), no(true));
    expect([desk.state?.link, desk.lost]).toEqual([null, true]);
  });

  test("already stopped is stopped", async () => {
    await off((s) => closed(s).fail(no(false, "not-found")), none);
    expect(desk.state?.link).toBeNull();
  });

  test("with another in its place, the server's words are said", async () => {
    await expect(
      off((s) => closed(s).fail(no(false, "not-found")), has("l2"))
    ).rejects.toThrow("não");
    expect(desk.state?.link?.id).toBe("l2");
  });

  describe.each([
    ["an answer that never came", no(true)],
    ["a server that failed", no(false, "failed")],
  ])("%s", (_, lost) => {
    test("the server says what became of it: with no link there, it is off", async () => {
      await expect(off((s) => closed(s).fail(lost), none)).resolves.toBe(
        "done"
      );
      expect(desk.state?.link).toBeNull();
    });

    test.each([
      ["it can't be asked", no(true)],
      ["it won't say", no(false, "not-allowed")],
      ["the link is still there", has("l1")],
      ["another is in its place", has("l2")],
    ])("when %s, no one knows, and it is no refusal", async (__, after) => {
      await expect(off((s) => closed(s).fail(lost), after)).resolves.toBe(
        "unsure"
      );
      expect(desk.closing).toBeFalsy();
    });
  });

  test("signed out meanwhile, nothing is said", async () => {
    const turning = desk.turnOff(desk.state!.link!);
    desk.close();
    closed(server).fail(no(false));
    await expect(turning).resolves.toBeNull();
  });
});
