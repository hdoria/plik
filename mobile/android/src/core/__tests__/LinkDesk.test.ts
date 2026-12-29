import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LinkDesk } from "../LinkDesk";
import { Pairing } from "../Pairing";

const CODE = "c".repeat(32);
const HOME = "f".repeat(43);
const acme = new Pairing({ code: CODE, origin: "https://acme.example" });
const other = new Pairing({ code: CODE, origin: "https://other.example" });

const linkTo = (host: string, code = CODE): string =>
  `tucano://connect?url=${encodeURIComponent(`https://${host}`)}&code=${code}`;

// The same as in the iPhone's LinkDeskTests.swift.
describe("the question about a link from outside", () => {
  let drawn: number;
  let desk: LinkDesk;
  beforeEach(() => {
    drawn = 0;
    desk = new LinkDesk(() => {
      drawn += 1;
    });
    desk.asks(acme);
  });

  it("is about the same link until it closes, and the last one that came is read after", () => {
    const { question } = desk;
    expect([question?.link, desk.busy, drawn]).toStrictEqual([acme, false, 1]);
    desk.waits(linkTo("one.example"));
    desk.waits(linkTo("other.example"));
    expect(desk.question).toBe(question);
    desk.closed();
    expect([desk.question, drawn]).toStrictEqual([null, 2]);
    expect(desk.turn()).toBe(linkTo("other.example"));
    expect(desk.turn()).toBeNull();
  });

  it("doesn't come twice for the same link", () => {
    desk.waits(linkTo("acme.example"));
    desk.waits(linkTo("ACME.example:443"));
    expect(desk.turn()).toBeNull();
  });

  it("is another for another code of the same server, and for the same link once more", () => {
    const newer = linkTo("acme.example", "d".repeat(32));
    desk.waits(newer);
    expect(desk.turn()).toBe(newer);
    const first = desk.question?.id;
    desk.closed();
    desk.asks(acme);
    expect(desk.question?.id).not.toBe(first);
  });

  it("is followed by no other to the server that this phone just connected to", () => {
    desk.waits(linkTo("acme.example", "d".repeat(32)));
    desk.connected("https://other.example");
    desk.connected("https://acme.example");
    expect(desk.turn()).toBeNull();
    desk.waits(linkTo("other.example"));
    desk.connected("https://acme.example");
    expect(desk.turn()).toBe(linkTo("other.example"));
  });
});

describe("a link from outside, once the person agreed to its address", () => {
  let asked: string[];
  let used: Pairing[];
  let drawn: number;
  let answer: (name: string | null) => void;
  let desk: LinkDesk;
  const use = (link: Pairing): void => {
    used.push(link);
  };
  const settles = async (ms = 0): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    [asked, used, drawn] = [[], [], 0];
    desk = new LinkDesk(
      () => {
        drawn += 1;
      },
      async (origin) => {
        asked.push(origin);
        return await new Promise((resolve) => {
          answer = resolve;
        });
      }
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks nothing of the address before that", async () => {
    await settles(5000);
    expect([asked, desk.busy]).toStrictEqual([[], false]);
  });

  it("is used at once when its server has no name", async () => {
    void desk.agreed(acme, use);
    expect([desk.reading, desk.busy, used, drawn]).toStrictEqual([
      true,
      true,
      [],
      1,
    ]);
    answer(null);
    await settles();
    expect(asked).toStrictEqual(["https://acme.example"]);
    expect(used).toStrictEqual([acme]);
    expect([desk.reading, desk.asking, desk.busy]).toStrictEqual([
      false,
      null,
      false,
    ]);
  });

  it("is asked about again, with the name, and nothing of it is used", async () => {
    void desk.agreed(acme, use);
    answer("Acme Works");
    await settles(600);
    expect(desk.asking).toStrictEqual({ link: acme, name: "Acme Works" });
    expect([desk.reading, desk.busy, used]).toStrictEqual([false, true, []]);
    expect(drawn).toBe(2);
    desk.answered();
    expect([desk.asking, desk.busy, used, drawn]).toStrictEqual([
      null,
      false,
      [],
      3,
    ]);
  });

  it("has the name no sooner than a second tap is over", async () => {
    void desk.agreed(acme, use);
    await settles(100);
    answer("Acme Works");
    await settles(499);
    expect([desk.reading, desk.asking]).toStrictEqual([true, null]);
    await settles(1);
    expect(desk.asking?.name).toBe("Acme Works");
  });

  it("waits no more for a name that took its time", async () => {
    void desk.agreed(acme, use);
    await settles(900);
    answer("Acme Works");
    await settles(1);
    expect(desk.asking?.name).toBe("Acme Works");
  });

  it("is one at a time: no other yes counts until it is used or let go", async () => {
    void desk.agreed(acme, use);
    void desk.agreed(acme, use);
    void desk.agreed(other, use);
    answer("Acme Works");
    await settles(600);
    void desk.agreed(other, use);
    await settles(600);
    expect(asked).toStrictEqual(["https://acme.example"]);
    expect([desk.asking?.link, used]).toStrictEqual([acme, []]);
  });

  it("can be opened again after a no", async () => {
    void desk.agreed(acme, use);
    answer("Acme Works");
    await settles(600);
    desk.answered();
    void desk.agreed(acme, use);
    answer("Acme Works");
    await settles(600);
    expect(asked).toHaveLength(2);
    expect(desk.asking).toStrictEqual({ link: acme, name: "Acme Works" });
  });

  it("is used before the screen is drawn again, which would let go of it", async () => {
    let wasReading: boolean | undefined;
    void desk.agreed(acme, () => {
      wasReading = desk.reading;
      expect(drawn).toBe(1);
    });
    answer(null);
    await settles();
    expect([wasReading, drawn]).toStrictEqual([false, 2]);
  });

  it("asks no name of a computer at home", async () => {
    const home = acme.copy({ pin: HOME });
    void desk.agreed(home, use);
    await settles();
    expect([asked, used]).toStrictEqual([[], [home]]);
  });
});
