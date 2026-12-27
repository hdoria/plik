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
const MASKED = "j•••@example.com";
const toAddress = new Pairing.InviteInfo("Ana", "Júlia", null, {
  codeTo: MASKED,
  invited: ana,
});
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

  ask = (email: string | null, flow: string | null) =>
    this.#call<Asked>("ask", email, flow);
  askMember = (email: string, flow: string | null) =>
    this.#call<Asked>("askMember", email, flow);
  join = (flow: string, name: string) => this.#call<Joined>("join", flow, name);
  joinOne = (name: string) => this.#call<string>("joinOne", name);
  read = () =>
    this.#call<Pairing.InviteInfo | "moved" | "too-many" | null>("read");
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
    [{ status: "too-many" }, { kind: "too-many" }],
    [{ status: "unreachable" }, { kind: "no-answer" }],
    [{ status: "moved" }, { kind: "moved" }],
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

  it("says on opening that an invite for one is over, before any name", async () => {
    const { after, desk, door } = start();
    await after(
      desk.open(),
      new Pairing.InviteInfo("Ana", null, null, "stopped")
    );
    expect([desk.step, desk.owner, desk.several]).toStrictEqual([
      "stopped",
      "Ana",
      false,
    ]);
    await expect(desk.joinOne("Rui")).resolves.toBeNull();
    expect(door.asked).toHaveLength(1);
  });

  it("never takes an answer that didn't come for an invite that is over", async () => {
    const { after, desk } = start();
    for (const lost of [null, "moved", "too-many"] as const) {
      await after(desk.open(), lost);
      expect(desk.step).toBe("reading");
    }
    await after(desk.open(), forOne);
    expect([desk.step, desk.problem]).toStrictEqual(["one", null]);
  });

  it("knows a link for several people from an invite for one, whatever ends it", async () => {
    const link = await atEmail();
    await link.after(link.desk.sendCode("a@b.co"), { status: "closed" });
    expect([link.desk.step, link.desk.several]).toStrictEqual([
      "stopped",
      true,
    ]);
    const over = start();
    await over.after(
      over.desk.open(),
      new Pairing.InviteInfo("Ana", null, "stopped")
    );
    expect(over.desk.several).toBe(true);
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

  it("is not told as the internet's when the address leads somewhere else, and is still no refusal", async () => {
    const code = await atCode();
    await code.after(code.desk.enter("123456"), { status: "moved" });
    expect([code.desk.step, code.desk.problem]).toStrictEqual([
      "code",
      { kind: "moved" },
    ]);
    const { after, desk } = await atName();
    await after(desk.join("Rui"), { status: "moved" });
    expect([desk.step, desk.problem]).toStrictEqual([
      "name",
      { kind: "moved" },
    ]);
    await after(desk.join("Rui"), { status: "refused", why: "It is over." });
    expect([desk.step, desk.problem]).toStrictEqual([
      "email",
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

describe("the field to go to", () => {
  it("is the one of the step they were led to, by what they did", async () => {
    const { after, desk } = await atEmail();
    // The invite is read first: nobody did anything yet.
    expect(desk.next).toBeNull();
    const sending = desk.sendCode("rui@example.com");
    expect(desk.next).toBeNull();
    await after(sending, sent());
    expect(desk.next).toBe("code");
    await after(desk.enter("123456"), proved);
    expect(desk.next).toBe("name");
    desk.change();
    expect([desk.step, desk.next]).toStrictEqual(["email", "email"]);
  });

  it("is the code after the yes to an address, which has no field to go back to", async () => {
    const { after, desk } = start();
    await after(desk.open(), toAddress);
    expect(desk.next).toBeNull();
    await after(desk.confirm(), sent());
    expect(desk.next).toBe("code");
    desk.change();
    expect([desk.step, desk.next]).toStrictEqual(["confirm", null]);
  });

  it("is none where they already are, even the second time it fails", async () => {
    const { after, clock, desk } = await atCode();
    clock.now += 30_000;
    await after(desk.resend(), sent(null));
    expect([desk.step, desk.next]).toStrictEqual(["code", null]);
    for (const left of [2, 1]) {
      await after(desk.enter("111111"), { left, status: "wrong" });
      expect([desk.step, desk.next]).toStrictEqual(["code", null]);
    }
    await after(desk.enter("123456"), proved);
    await after(desk.join("Rui"), {
      flow: OTHER,
      invited: rui,
      status: "changed",
    });
    expect([desk.step, desk.changed, desk.next]).toStrictEqual([
      "name",
      true,
      null,
    ]);
  });

  it("is none when it starts again: why is heard first", async () => {
    const { after, desk } = await atCode();
    await after(desk.enter("111111"), { left: 0, status: "wrong" });
    expect([desk.step, desk.problem, desk.next]).toStrictEqual([
      "email",
      { kind: "no-tries" },
      null,
    ]);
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

  it.each([
    [null, { kind: "no-answer" }],
    ["too-many", { kind: "too-many" }],
    ["moved", { kind: "moved" }],
  ])(
    "asks for nothing until the server says which link it is, and reads it again: %s",
    async (answer, problem) => {
      const { after, desk, door } = start();
      await after(desk.open(), answer);
      const now = () => [desk.step, desk.owner, desk.problem, desk.busy];
      expect(now()).toStrictEqual(["reading", null, problem, false]);
      await expect(desk.joinOne("Júlia")).resolves.toBeNull();
      // One of two quick taps goes, and it may fail again.
      const again = desk.open();
      expect(now()).toStrictEqual(["reading", null, null, true]);
      await desk.open();
      await after(again, answer);
      expect(now()).toStrictEqual(["reading", null, problem, false]);
      await after(desk.open(), several);
      expect(now()).toStrictEqual(["email", "Ana", null, false]);
      expect(door.asked).toStrictEqual([["read"], ["read"], ["read"]]);
    }
  );
});

describe("an invite for one person that asks for the code sent to them", () => {
  const atConfirm = async () => {
    const here = start();
    await here.after(here.desk.open(), toAddress);
    return here;
  };
  const atTheirCode = async () => {
    const here = await atConfirm();
    await here.after(here.desk.confirm(), sent());
    return here;
  };
  const atTheirName = async () => {
    const here = await atTheirCode();
    await here.after(here.desk.enter("123456"), proved);
    return here;
  };

  it("says where the code goes, and takes the code and the name", async () => {
    const { after, desk, door } = await atConfirm();
    expect([
      desk.step,
      desk.codeTo,
      desk.invited,
      desk.suggested,
    ]).toStrictEqual(["confirm", MASKED, ana, "Júlia"]);
    await after(desk.confirm(), sent());
    expect([desk.step, desk.email]).toStrictEqual(["code", MASKED]);
    await after(desk.enter("123456"), proved);
    expect(desk.step).toBe("name");
    await expect(
      after(desk.join(" Júlia "), { key: KEY, status: "in" })
    ).resolves.toStrictEqual({ joined: true, key: KEY });
    // The address is the server's to know: this phone never says one.
    expect(door.asked).toStrictEqual([
      ["read"],
      ["ask", null, null],
      ["use", FIRST, "123456"],
      ["join", PROVED, "Júlia"],
    ]);
  });

  it("takes no address nor a name before the code", async () => {
    const { desk, door } = await atConfirm();
    await desk.sendCode("other@example.com");
    await expect(desk.joinOne("Júlia")).resolves.toBeNull();
    expect([desk.step, door.asked]).toStrictEqual(["confirm", [["read"]]]);
  });

  it("opens the account of someone who has one", async () => {
    const { after, desk } = await atTheirCode();
    await expect(
      after(desk.enter("123456"), { key: KEY, status: "in" })
    ).resolves.toStrictEqual({ joined: false, key: KEY });
  });

  it("sends one of two quick taps", async () => {
    const { after, desk, door } = await atConfirm();
    const first = desk.confirm();
    await desk.confirm();
    await after(first, sent());
    await desk.confirm();
    expect(door.asked).toHaveLength(2);
  });

  it("sends another code to the same address, with the request there was", async () => {
    const { after, clock, desk, door } = await atTheirCode();
    await desk.resend();
    expect(door.asked).toHaveLength(2);
    clock.now += 30_000;
    await after(desk.resend(), sent(null));
    expect(door.asked.at(-1)).toStrictEqual(["ask", null, FIRST]);
    expect([desk.step, desk.email]).toStrictEqual(["code", MASKED]);
  });

  it.each<[Asked, JoinDesk["problem"]]>([
    [{ status: "too-many" }, { kind: "too-many" }],
    [{ status: "unreachable" }, { kind: "no-answer" }],
    [{ status: "moved" }, { kind: "moved" }],
    [
      { retryIn: 61, status: "limited" },
      { kind: "limited", minutes: 2 },
    ],
  ])("says why no code went, and stays: %o", async (answer, problem) => {
    const { after, desk } = await atConfirm();
    await after(desk.confirm(), answer);
    expect([desk.step, desk.problem, desk.busy]).toStrictEqual([
      "confirm",
      problem,
      false,
    ]);
  });

  it.each<[Used, string]>([
    [{ left: 0, status: "wrong" }, "no-tries"],
    [{ status: "gone" }, "late"],
  ])("starts again from where the code goes: %o", async (used, kind) => {
    const { after, desk, door } = await atTheirCode();
    await after(desk.enter("111111"), used);
    expect([desk.step, desk.problem]).toStrictEqual(["confirm", { kind }]);
    await after(desk.confirm(), sent(OTHER));
    expect(door.asked.at(-1)).toStrictEqual(["ask", null, null]);
  });

  it("asks for another code from the name too, once the first is past its time", async () => {
    const { after, desk } = await atTheirName();
    await after(desk.join("Júlia"), { status: "refused", why: "It is over." });
    expect([desk.step, desk.problem]).toStrictEqual([
      "name",
      { kind: "said", why: "It is over." },
    ]);
    desk.change();
    expect([desk.step, desk.problem, desk.codeTo]).toStrictEqual([
      "confirm",
      null,
      MASKED,
    ]);
  });

  it("says that it stopped, at the code or before it", async () => {
    const before = await atConfirm();
    await before.after(before.desk.confirm(), { status: "closed" });
    const at = await atTheirCode();
    await at.after(at.desk.enter("123456"), { status: "closed" });
    for (const { desk } of [before, at]) {
      expect([desk.step, desk.codeTo, desk.invited]).toStrictEqual([
        "stopped",
        MASKED,
        null,
      ]);
    }
  });

  it("shows an invite that changed, and waits for another yes", async () => {
    const { after, desk, door } = await atTheirName();
    const answer: Joined = { flow: OTHER, invited: rui, status: "changed" };
    await expect(after(desk.join("Júlia"), answer)).resolves.toBeNull();
    expect([desk.changed, desk.invited]).toStrictEqual([true, rui]);
    await after(desk.join("Júlia"), { key: KEY, status: "in" });
    expect(door.asked.at(-1)).toStrictEqual(["join", OTHER, "Júlia"]);
  });

  it("stays an invite for one after the whole email was typed", async () => {
    const { after, desk } = await atTheirName();
    await after(desk.join("Júlia"), { status: "unreachable" });
    await after(desk.join("Júlia"), { status: "refused", why: "It is over." });
    await after(desk.confirm(), { status: "closed" });
    await after(desk.sendCode("a@b.co"), { status: "closed" });
    expect([desk.step, desk.codeTo, desk.several]).toStrictEqual([
      "stopped",
      null,
      false,
    ]);
  });

  // The invite is spent by then, and only the whole address opens the account.
  it("after a lost yes, takes the email of who may be in", async () => {
    const { after, desk, door } = await atTheirName();
    await after(desk.join("Júlia"), { status: "unreachable" });
    expect([desk.step, desk.problem]).toStrictEqual([
      "name",
      { kind: "no-answer" },
    ]);
    await after(desk.join("Júlia"), { status: "refused", why: "It is over." });
    expect([desk.step, desk.problem]).toStrictEqual([
      "confirm",
      { kind: "maybe-in" },
    ]);
    await after(desk.confirm(), { status: "closed" });
    expect([desk.step, desk.problem, desk.codeTo]).toStrictEqual([
      "email",
      { kind: "maybe-in" },
      null,
    ]);
    await after(desk.sendCode(" julia@example.com "), sent(OTHER));
    expect([desk.step, desk.email]).toStrictEqual([
      "code",
      "julia@example.com",
    ]);
    await expect(
      after(desk.enter("123456"), { key: KEY, status: "in" })
    ).resolves.toStrictEqual({ joined: false, key: KEY });
    expect(door.asked.slice(5)).toStrictEqual([
      ["ask", null, null],
      ["askMember", "julia@example.com", null],
      ["use", OTHER, "123456"],
    ]);
  });

  it("goes on by the invite when the lost yes never got there", async () => {
    const { after, desk, door } = await atTheirName();
    await after(desk.join("Júlia"), { status: "unreachable" });
    desk.change();
    await after(desk.confirm(), sent(OTHER));
    await after(desk.enter("123456"), proved);
    await after(desk.join("Júlia"), {
      status: "refused",
      why: "That name is taken.",
    });
    expect([desk.step, desk.problem]).toStrictEqual([
      "name",
      { kind: "said", why: "That name is taken." },
    ]);
    expect(door.asked.map(([what]) => what)).not.toContain("askMember");
  });

  it("asks nothing more once they left", async () => {
    const { desk, door } = await atConfirm();
    desk.close();
    await desk.confirm();
    expect(door.asked).toHaveLength(1);
  });
});

describe("an invite that asks for a code no one can send now", () => {
  const waiting = [
    ["for several people", new Pairing.InviteInfo("Ana", null, "no-code")],
    ["for one", new Pairing.InviteInfo("Ana", "Júlia", null, "no-code")],
  ] as const;

  it.each(waiting)(
    "says so on opening, and asks for nothing: %s",
    async (_, info) => {
      const { after, desk, door } = start();
      await after(desk.open(), info);
      expect([
        desk.step,
        desk.over,
        desk.owner,
        desk.invited,
        desk.codeTo,
        desk.problem,
        desk.busy,
      ]).toStrictEqual(["no-code", true, "Ana", null, null, null, false]);
      await desk.confirm();
      await desk.sendCode("rui@example.com");
      await desk.resend();
      await desk.enter("123456");
      await desk.join("Rui");
      await desk.joinOne("Rui");
      desk.change();
      // Read once: the link opened again is another desk.
      await desk.open();
      expect([desk.step, door.asked]).toStrictEqual(["no-code", [["read"]]]);
    }
  );

  const midway: [
    string,
    Pairing.InviteInfo,
    JoinDesk["step"],
    Used | null,
    (desk: JoinDesk) => Promise<unknown>,
  ][] = (
    [
      ["for several people", several],
      ["for one", toAddress],
    ] as const
  ).flatMap(([whose, info]) => {
    const ask = (desk: JoinDesk) =>
      info === several ? desk.sendCode("rui@example.com") : desk.confirm();
    const before = info === several ? "email" : "confirm";
    return [
      [`${whose}, asking for the code`, info, before, null, ask],
      [
        `${whose}, with the code`,
        info,
        "code",
        null,
        (desk: JoinDesk) => desk.enter("123456"),
      ],
      [
        `${whose}, with the name`,
        info,
        "name",
        proved,
        (desk: JoinDesk) => desk.join("Rui"),
      ],
    ];
  });

  /** Opened, and taken as far as this step. */
  const upTo = async (
    info: Pairing.InviteInfo,
    step: JoinDesk["step"],
    used: Used | null
  ) => {
    const here = start();
    const { after, desk } = here;
    await after(desk.open(), info);
    if (step === "code" || step === "name") {
      await after(
        info === several ? desk.sendCode("rui@example.com") : desk.confirm(),
        sent()
      );
    }
    if (used !== null) {
      await after(desk.enter("123456"), used);
    }
    expect(desk.step).toBe(step);
    return here;
  };

  it.each(midway)(
    "says the same when it is found out midway: %s",
    async (_, info, step, used, go) => {
      const { after, desk, door } = await upTo(info, step, used);
      await after(go(desk), { status: "no-email" });
      expect([
        desk.step,
        desk.over,
        desk.problem,
        desk.invited,
        desk.busy,
      ]).toStrictEqual(["no-code", true, null, null, false]);
      const asked = door.asked.length;
      await go(desk);
      desk.change();
      expect([desk.step, door.asked.length]).toStrictEqual(["no-code", asked]);
    }
  );

  it.each(midway)(
    "is not what a lost answer says: %s",
    async (_, info, step, used, go) => {
      const { after, desk } = await upTo(info, step, used);
      await after(go(desk), { status: "unreachable" });
      expect([desk.step, desk.problem]).toStrictEqual([
        step,
        { kind: "no-answer" },
      ]);
    }
  );

  it("says it for another code too", async () => {
    const { after, clock, desk } = await atCode();
    clock.now += 30_000;
    await after(desk.resend(), { status: "no-email" });
    expect([desk.step, desk.problem]).toStrictEqual(["no-code", null]);
  });

  // They may have joined: another invite isn't what they need.
  it("doesn't send away someone whose yes was lost", async () => {
    const { after, desk } = await atName();
    await after(desk.join("Rui"), { status: "unreachable" });
    await after(desk.join("Rui"), { status: "no-email" });
    expect([desk.step, desk.problem]).toStrictEqual([
      "name",
      { kind: "no-email" },
    ]);
    // The doubt is still there: a no may be of the yes that went through.
    await after(desk.join("Rui"), { status: "refused", why: "It is over." });
    expect([desk.step, desk.problem]).toStrictEqual([
      "email",
      { kind: "maybe-in" },
    ]);
    await after(desk.sendCode("rui@example.com"), { status: "no-email" });
    expect([desk.step, desk.problem]).toStrictEqual([
      "email",
      { kind: "no-email" },
    ]);
    await after(desk.sendCode("rui@example.com"), sent(OTHER));
    await after(desk.enter("123456"), { status: "no-email" });
    expect([desk.step, desk.problem]).toStrictEqual([
      "code",
      { kind: "no-email" },
    ]);
  });

  it("is not one that is over, nor one that goes on", async () => {
    const steps: unknown[] = [];
    for (const info of [
      several,
      toAddress,
      forOne,
      new Pairing.InviteInfo("Ana", null, "stopped"),
      new Pairing.InviteInfo("Ana", null, null, "stopped"),
    ]) {
      const { after, desk } = start();
      steps.push([desk.step, desk.over]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one desk at a time
      await after(desk.open(), info);
      steps.push([desk.step, desk.over]);
    }
    const reading = ["reading", false];
    expect(steps).toStrictEqual([
      reading,
      ["email", false],
      reading,
      ["confirm", false],
      reading,
      ["one", false],
      reading,
      ["stopped", true],
      reading,
      ["stopped", true],
    ]);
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
    await reading.after(reading.desk.open(), null);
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
    ).toStrictEqual([1, 1, 1, 6]);
  });

  it("has no secret of the request in what a log would write", async () => {
    const { desk } = await atName();
    expect(JSON.stringify(desk)).not.toContain(PROVED);
    expect(Object.values(desk)).not.toContain(PROVED);
  });
});
