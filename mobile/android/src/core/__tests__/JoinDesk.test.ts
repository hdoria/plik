import { describe, expect, it } from "vitest";

import { codeDigits, JoinDesk } from "../JoinDesk";
import type { CameIn } from "../JoinDesk";
import type { Asked, JoinDoor, Joined, Used } from "../JoinDoor";
import { Pairing } from "../Pairing";

const KEY = "p_abcdefghijklmnopqrstuvwxyz";
const [FIRST, PROVED, OTHER] = ["flow-first", "flow-proved", "flow-other"];
const ana = new Pairing.Invited("Ana", "You join as a Member.", null);
const rui = new Pairing.Invited("Rui", "You join as an Admin.", null);
const several = new Pairing.InviteInfo("Ana", null, ana);
const forOne = new Pairing.InviteInfo("Ana", "Júlia");
const sent = (flow: string | null = FIRST): Asked => ({
  flow,
  resendIn: 30,
  status: "sent",
});
const proved: Used = { flow: PROVED, invited: ana, status: "join" };

/** A server whose answers wait until the test gives them. */
class Door implements JoinDoor {
  readonly asked: unknown[][] = [];
  #waiting: { no: (e: Error) => void; yes: (v: unknown) => void }[] = [];

  #call<T>(...what: unknown[]): Promise<T> {
    this.asked.push(what);
    return new Promise<unknown>((yes, no) => {
      this.#waiting.push({ no, yes });
    }) as Promise<T>;
  }

  ask = (email: string, flow: string | null) =>
    this.#call<Asked>("ask", email, flow);
  askMember = (email: string, flow: string | null) =>
    this.#call<Asked>("askMember", email, flow);
  join = (flow: string, name: string) => this.#call<Joined>("join", flow, name);
  joinOne = (name: string) => this.#call<string>("joinOne", name);
  read = () => this.#call<Pairing.InviteInfo | "too-many" | null>("read");
  use = (flow: string, code: string) => this.#call<Used>("use", flow, code);

  answer(
    value: Asked | Error | Joined | Pairing.InviteInfo | Used | null | string
  ) {
    const next = this.#waiting.shift();
    if (value instanceof Error) {
      next?.no(value);
    } else {
      next?.yes(value);
    }
  }
}

const start = () => {
  const door = new Door();
  const clock = { now: 1_000_000 };
  const desk = new JoinDesk(door, undefined, () => clock.now);
  /** What was asked, once its answer came. */
  const after = async <T>(
    going: Promise<T>,
    answer: Parameters<Door["answer"]>[0]
  ): Promise<T> => {
    door.answer(answer);
    return await going;
  };
  return { after, clock, desk, door };
};

/** Until what was answered led to the next question. */
const settled = () =>
  new Promise((resolve) => {
    setTimeout(resolve);
  });

const atEmail = async () => {
  const here = start();
  await here.after(here.desk.open(), several);
  return here;
};
const atCode = async () => {
  const here = await atEmail();
  await here.after(here.desk.sendCode(" rui@example.com "), sent());
  return here;
};
const atName = async () => {
  const here = await atCode();
  await here.after(here.desk.enter("123456"), proved);
  return here;
};

describe("coming in by a link for several people", () => {
  it("says who invited and what they come in as, then takes the email, the code and the name", async () => {
    const { after, desk, door } = start();
    const reading = desk.open();
    expect([desk.step, desk.owner]).toStrictEqual(["reading", null]);
    await after(reading, several);
    expect([desk.step, desk.owner, desk.invited]).toStrictEqual([
      "email",
      "Ana",
      ana,
    ]);
    await after(desk.sendCode(" rui@example.com "), sent());
    expect([desk.step, desk.email]).toStrictEqual(["code", "rui@example.com"]);
    await expect(after(desk.enter("123 456"), proved)).resolves.toBeNull();
    expect(desk.step).toBe("name");
    await expect(
      after(desk.join(" Rui "), { key: KEY, status: "in" })
    ).resolves.toStrictEqual({ joined: true, key: KEY });
    expect(door.asked).toStrictEqual([
      ["read"],
      ["ask", "rui@example.com", null],
      ["use", FIRST, "123456"],
      ["join", PROVED, "Rui"],
    ]);
  });

  it("opens the account of someone who has one, without a name", async () => {
    const { after, desk } = await atCode();
    await expect(
      after(desk.enter("123456"), { key: KEY, status: "in" })
    ).resolves.toStrictEqual({ joined: false, key: KEY });
    expect(desk.step).toBe("code");
  });

  it("sends one of two quick taps", async () => {
    const { after, desk, door } = await atEmail();
    const first = desk.sendCode("rui@example.com");
    await desk.sendCode("rui@example.com");
    await after(first, sent());
    const code = desk.enter("123456");
    await desk.enter("123456");
    await after(code, proved);
    const yes = desk.join("Rui");
    await expect(desk.join("Rui")).resolves.toBeNull();
    await after(yes, { key: KEY, status: "in" });
    expect(door.asked.map(([what]) => what)).toStrictEqual([
      "read",
      "ask",
      "use",
      "join",
    ]);
  });

  it("asks nothing with nothing typed, nor spends a try on part of a code", async () => {
    const { after, desk, door } = await atEmail();
    await desk.sendCode("  ");
    await after(desk.sendCode("rui@example.com"), sent());
    await desk.enter("12345");
    await after(desk.enter("123456"), proved);
    await desk.join("  ");
    expect(door.asked).toHaveLength(3);
    expect(["12 34-56", "1234567", "a1"].map(codeDigits)).toStrictEqual([
      "123456",
      "123456",
      "1",
    ]);
  });

  it.each<[Asked, unknown]>([
    [{ status: "bad-email" }, { kind: "bad-email" }],
    [{ status: "no-email" }, { kind: "no-email" }],
    [{ status: "too-many" }, { kind: "too-many" }],
    [{ status: "unreachable" }, { kind: "no-answer" }],
    [
      { retryIn: 61, status: "limited" },
      { kind: "limited", minutes: 2 },
    ],
    [
      { retryIn: 0, status: "limited" },
      { kind: "limited", minutes: 1 },
    ],
  ])("stays at the email when %o", async (answer, problem) => {
    const { after, desk } = await atEmail();
    await after(desk.sendCode("rui@example.com"), answer);
    expect([desk.step, desk.problem, desk.busy]).toStrictEqual([
      "email",
      problem,
      false,
    ]);
  });

  it("says what is left of a wrong code, and starts again with none left or a late one", async () => {
    const wrong = await atCode();
    await wrong.after(wrong.desk.enter("111111"), { left: 2, status: "wrong" });
    expect([wrong.desk.step, wrong.desk.problem]).toStrictEqual([
      "code",
      { kind: "wrong", left: 2 },
    ]);
    await wrong.after(wrong.desk.enter("111111"), { left: 0, status: "wrong" });
    expect([wrong.desk.step, wrong.desk.problem]).toStrictEqual([
      "email",
      { kind: "no-tries" },
    ]);
    await wrong.after(wrong.desk.sendCode("rui@example.com"), sent(OTHER));
    // A request that ended is not named again.
    expect(wrong.door.asked.at(-1)).toStrictEqual([
      "ask",
      "rui@example.com",
      null,
    ]);

    const late = await atCode();
    await late.after(late.desk.enter("111111"), { status: "gone" });
    expect([late.desk.step, late.desk.email, late.desk.problem]).toStrictEqual([
      "email",
      "rui@example.com",
      { kind: "late" },
    ]);
  });

  it("asks for another code only when the server said, going on with the request there was", async () => {
    const { after, clock, desk, door } = await atCode();
    await desk.resend();
    expect([desk.mayResend, door.asked.length]).toStrictEqual([false, 2]);
    clock.now += 30_000;
    expect(desk.mayResend).toBe(true);
    // Too soon for the server: the code that went still counts.
    await after(desk.resend(), sent(null));
    expect(door.asked.at(-1)).toStrictEqual(["ask", "rui@example.com", FIRST]);
    clock.now += 30_000;
    await after(desk.resend(), sent(OTHER));
    await after(desk.enter("123456"), proved);
    expect(door.asked.slice(-2)).toStrictEqual([
      ["ask", "rui@example.com", FIRST],
      ["use", OTHER, "123456"],
    ]);
  });

  it("goes back to correct the email", async () => {
    const { after, desk, door } = await atCode();
    desk.change();
    expect(desk.step).toBe("email");
    await after(desk.sendCode("rua@example.com"), sent(OTHER));
    expect(desk.email).toBe("rua@example.com");
    await after(desk.enter("123456"), proved);
    expect(door.asked.slice(2)).toStrictEqual([
      ["ask", "rua@example.com", null],
      ["use", OTHER, "123456"],
    ]);
  });

  // The address stays confirmed for 30 minutes only (docs/adr/0013).
  it("goes back to the email from the name too, with nothing of the request there was", async () => {
    const { after, desk, door } = await atCode();
    await after(desk.enter("123456"), {
      flow: PROVED,
      invited: rui,
      status: "join",
    });
    await after(desk.join("Rui"), {
      flow: OTHER,
      invited: rui,
      status: "changed",
    });
    await after(desk.join("Rui"), { status: "refused", why: "It is over." });
    const yes = desk.join("Rui");
    desk.change();
    expect(desk.step).toBe("name"); // not while the yes is on its way
    await after(yes, { flow: OTHER, invited: rui, status: "changed" });
    desk.change();
    // What the link says, and not the invite of the address that is left behind.
    expect([desk.step, desk.problem, desk.changed, desk.invited]).toStrictEqual(
      ["email", null, false, ana]
    );
    await after(desk.sendCode("rui@example.com"), sent());
    expect(door.asked.at(-1)).toStrictEqual(["ask", "rui@example.com", null]);
  });

  it("has no email to go back to before one was asked for", async () => {
    const one = start();
    await one.after(one.desk.open(), forOne);
    const over = start();
    await over.after(
      over.desk.open(),
      new Pairing.InviteInfo("Ana", null, "stopped")
    );
    for (const { desk } of [one, over]) {
      desk.change();
    }
    expect([one.desk.step, over.desk.step]).toStrictEqual(["one", "stopped"]);
  });

  it("says so at any step when the link lets no one in anymore", async () => {
    const read = start();
    await read.after(
      read.desk.open(),
      new Pairing.InviteInfo("Ana", null, "stopped")
    );
    const email = await atEmail();
    await email.after(email.desk.sendCode("a@b.co"), { status: "closed" });
    const code = await atCode();
    await code.after(code.desk.enter("123456"), { status: "closed" });
    expect(
      [read, email, code].map(({ desk }) => [desk.step, desk.owner])
    ).toStrictEqual([
      ["stopped", "Ana"],
      ["stopped", "Ana"],
      ["stopped", "Ana"],
    ]);
  });

  it("shows an invite that changed, and waits for another yes", async () => {
    const { after, desk, door } = await atName();
    await expect(
      after(desk.join("Rui"), { flow: OTHER, invited: rui, status: "changed" })
    ).resolves.toBeNull();
    expect([desk.step, desk.changed, desk.invited]).toStrictEqual([
      "name",
      true,
      rui,
    ]);
    expect(door.asked).toHaveLength(4);
    const yes = desk.join("Rui");
    expect(door.asked.at(-1)).toStrictEqual(["join", OTHER, "Rui"]);
    await after(yes, { key: KEY, status: "in" });
    expect(desk.changed).toBe(false);
  });
});

describe("an answer that never came", () => {
  it("is no refusal of the code: the same one goes again", async () => {
    const { after, desk, door } = await atCode();
    await after(desk.enter("123456"), { status: "unreachable" });
    expect([desk.step, desk.problem]).toStrictEqual([
      "code",
      { kind: "no-answer" },
    ]);
    await after(desk.enter("123456"), proved);
    expect(door.asked.slice(-2)).toStrictEqual([
      ["use", FIRST, "123456"],
      ["use", FIRST, "123456"],
    ]);
  });

  it("is no refusal of the yes either: a no after it may be of one that went through", async () => {
    const { after, desk, door } = await atName();
    await after(desk.join("Rui"), { status: "unreachable" });
    expect([desk.step, desk.problem]).toStrictEqual([
      "name",
      { kind: "no-answer" },
    ]);
    await after(desk.join("Rui"), { status: "refused", why: "It is over." });
    expect(door.asked.at(-1)).toStrictEqual(["join", PROVED, "Rui"]);
    expect([desk.step, desk.email, desk.problem]).toStrictEqual([
      "email",
      "rui@example.com",
      { kind: "maybe-in" },
    ]);
  });

  // They may have joined before the link stopped: then the invite is no longer needed.
  it("asks for the code without the invite when the link stopped after a lost yes", async () => {
    const { after, clock, desk, door } = await atName();
    await after(desk.join("Rui"), { status: "unreachable" });
    await after(desk.join("Rui"), { status: "refused", why: "It is over." });
    const again = desk.sendCode("Rui@example.com");
    door.answer({ status: "closed" });
    await settled();
    await after(again, sent(OTHER));
    expect([desk.step, desk.problem]).toStrictEqual(["code", null]);
    clock.now += 30_000;
    const another = desk.resend();
    door.answer({ status: "closed" });
    await settled();
    await after(another, sent(null));
    // Another request that ended: the doubt is still there.
    await after(desk.enter("111111"), { left: 0, status: "wrong" });
    const last = desk.sendCode("rui@example.com");
    door.answer({ status: "closed" });
    await settled();
    await after(last, sent(FIRST));
    await expect(
      after(desk.enter("123456"), { key: KEY, status: "in" })
    ).resolves.toStrictEqual({ joined: false, key: KEY });
    expect(door.asked.slice(5)).toStrictEqual([
      ["ask", "Rui@example.com", null],
      ["askMember", "Rui@example.com", null],
      ["ask", "Rui@example.com", OTHER],
      ["askMember", "Rui@example.com", OTHER],
      ["use", OTHER, "111111"],
      ["ask", "rui@example.com", null],
      ["askMember", "rui@example.com", null],
      ["use", FIRST, "123456"],
    ]);
  });

  it("keeps that in mind when the person goes back to the email by themselves", async () => {
    const { after, desk, door } = await atName();
    await after(desk.join("Rui"), { status: "unreachable" });
    desk.change();
    const asking = desk.sendCode("rui@example.com");
    door.answer({ status: "closed" });
    await settled();
    await after(asking, sent(OTHER));
    expect([desk.step, door.asked.at(-1)]).toStrictEqual([
      "code",
      ["askMember", "rui@example.com", null],
    ]);
  });

  it("takes the link's no for an address that never said yes, or that the code showed to be new", async () => {
    const other = await atName();
    await other.after(other.desk.join("Rui"), { status: "unreachable" });
    await other.after(other.desk.join("Rui"), { status: "refused", why: "" });
    await other.after(other.desk.sendCode("a@b.co"), { status: "closed" });
    const fresh = await atName();
    await fresh.after(fresh.desk.join("Rui"), { status: "unreachable" });
    await fresh.after(fresh.desk.join("Rui"), { status: "refused", why: "" });
    await fresh.after(fresh.desk.sendCode("rui@example.com"), sent());
    await fresh.after(fresh.desk.enter("123456"), proved);
    await fresh.after(fresh.desk.join("Rui"), {
      status: "refused",
      why: "That name is taken.",
    });
    expect([other.desk.step, fresh.desk.step]).toStrictEqual([
      "stopped",
      "name",
    ]);
    expect(
      [...other.door.asked, ...fresh.door.asked].map(([what]) => what)
    ).not.toContain("askMember");
  });

  it("leaves the server's words to a no that is one", async () => {
    const { after, desk } = await atName();
    const no: Joined = { status: "refused", why: "That name is taken." };
    await after(desk.join("Rui"), no);
    expect([desk.step, desk.problem]).toStrictEqual([
      "name",
      { kind: "said", why: "That name is taken." },
    ]);
    // Too many tries: nothing was done.
    await after(desk.join("Rui"), { status: "too-many" });
    await after(desk.join("Rui"), no);
    expect(desk.problem).toStrictEqual({
      kind: "said",
      why: "That name is taken.",
    });
    // The other invite was never said yes to.
    await after(desk.join("Rui"), { status: "unreachable" });
    await after(desk.join("Rui"), {
      flow: OTHER,
      invited: rui,
      status: "changed",
    });
    await after(desk.join("Rui"), no);
    expect(desk.step).toBe("name");
  });
});

describe("an invite for one person", () => {
  const join = (desk: JoinDesk, name = "Júlia"): Promise<CameIn | null> =>
    desk.joinOne(name);

  it("takes a name, and nothing else", async () => {
    const { after, desk, door } = start();
    await after(desk.open(), forOne);
    expect([desk.step, desk.owner, desk.suggested]).toStrictEqual([
      "one",
      "Ana",
      "Júlia",
    ]);
    const first = join(desk, " Júlia ");
    await join(desk);
    await expect(after(first, KEY)).resolves.toStrictEqual({
      joined: true,
      key: KEY,
    });
    expect(door.asked).toStrictEqual([["read"], ["joinOne", "Júlia"]]);
  });

  it.each([
    [new Pairing.RedeemError.Refused(), { kind: "used" }],
    [new Pairing.RedeemError.Said("Taken."), { kind: "said", why: "Taken." }],
    [new Pairing.RedeemError.Unreachable(), { kind: "no-answer" }],
  ])("says why not: %s", async (error, problem) => {
    const { after, desk } = start();
    await after(desk.open(), forOne);
    await after(join(desk), error);
    expect([desk.step, desk.problem, desk.busy]).toStrictEqual([
      "one",
      problem,
      false,
    ]);
  });

  it("asks which link it is before a name goes, when the server hadn't said", async () => {
    const { after, desk, door } = start();
    await after(desk.open(), null);
    expect([desk.step, desk.owner]).toStrictEqual(["one", ""]);
    await after(join(desk), null);
    expect([desk.step, desk.problem]).toStrictEqual([
      "one",
      { kind: "no-answer" },
    ]);
    await after(join(desk), several);
    expect([desk.step, desk.problem]).toStrictEqual(["email", null]);
    expect(door.asked).toStrictEqual([["read"], ["read"], ["read"]]);
  });

  it("says that it was too many tries, and not the internet, when that is why", async () => {
    const { after, desk, door } = start();
    await after(desk.open(), "too-many");
    expect([desk.step, desk.owner, desk.problem]).toStrictEqual([
      "one",
      "",
      null,
    ]);
    await after(join(desk), "too-many");
    expect([desk.step, desk.problem]).toStrictEqual([
      "one",
      { kind: "too-many" },
    ]);
    expect(door.asked).toStrictEqual([["read"], ["read"]]);
  });
});

describe("leaving", () => {
  it("keeps a key that was on its way, and lets nothing else go", async () => {
    const { after, desk, door } = await atName();
    const yes = desk.join("Rui");
    desk.close();
    await expect(after(yes, { key: KEY, status: "in" })).resolves.toStrictEqual(
      { joined: true, key: KEY }
    );
    await desk.join("Rui");
    expect(door.asked).toHaveLength(4);
  });

  it("asks nothing more, not even what an answer would lead to", async () => {
    const reading = start();
    reading.desk.close();
    await reading.desk.open();
    const one = start();
    await one.after(one.desk.open(), forOne);
    one.desk.close();
    await one.desk.joinOne("Júlia");
    const email = await atEmail();
    email.desk.close();
    await email.desk.sendCode("rui@example.com");
    const doubt = await atName();
    await doubt.after(doubt.desk.join("Rui"), { status: "unreachable" });
    await doubt.after(doubt.desk.join("Rui"), { status: "refused", why: "" });
    const asking = doubt.desk.sendCode("rui@example.com");
    doubt.desk.close();
    await doubt.after(asking, { status: "closed" });
    expect(
      [reading, one, email, doubt].map(({ door }) => door.asked.length)
    ).toStrictEqual([0, 1, 1, 6]);
  });

  it("has no secret of the request in what a log would write", async () => {
    const { desk } = await atName();
    expect(JSON.stringify(desk)).not.toContain(PROVED);
    expect(Object.values(desk)).not.toContain(PROVED);
  });
});
