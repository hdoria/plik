import { describe, expect, it } from "vitest";

import type { Mail } from "../src/core/mail/mailer";
import { cloudConfig, memberConfig } from "../src/server/cloud-config";
import type { CloudDirectory } from "../src/server/cloud-directory";
import { CloudEntry } from "../src/server/cloud-entry";
import { setLang } from "../src/shared/lang";

const root = "https://plik.chat";
const key = "x".repeat(43);
const first = { id: "north", name: "North", secret: key };
const other = { id: "south", name: "South", secret: "y".repeat(43) };
const settings = { origin: root, spaces: [first, other] };
const email = "rui@example.org";
const request = { email, ip: "192.0.2.3", lang: "pt", device: "Plik" } as const;
const idA = "a".repeat(43);
const idB = "b".repeat(43);
const admission = "c".repeat(43);

function setup() {
  let now = 300_000;
  const messages: Mail[] = [];
  const grants: string[] = [];
  const seats = new Map([
    ["north", idA],
    ["south", idB],
  ]);
  const directory: CloudDirectory = {
    async lookup(space, address) {
      const stamp = seats.get(space.id);
      return await Promise.resolve(
        stamp !== undefined && address === email
          ? { role: "member" as const, stamp }
          : undefined
      );
    },
    async issue(space, address, stamp) {
      grants.push(space.id);
      return await Promise.resolve(
        seats.get(space.id) === stamp && address === email
          ? admission
          : undefined
      );
    },
  };
  const door = new CloudEntry(cloudConfig(settings), {
    now: () => now,
    directory,
    send: async (mail) => {
      messages.push(mail);
      await Promise.resolve();
    },
  });
  const advance = (ms: number) => {
    now += ms;
  };
  const begin = async () => {
    const sent = door.ask(request);
    if (!("flow" in sent)) {
      throw new Error("limited");
    }
    await door.settle();
    const code = messages.at(-1)?.text.match(/\d{6}/u)?.[0];
    if (code === undefined) {
      throw new Error("no mail");
    }
    return { code, flow: sent.flow };
  };
  const prove = async () => {
    const { flow, code } = await begin();
    const result = await door.prove(flow, code);
    if (!("selection" in result)) {
      throw new Error("refused");
    }
    return result;
  };
  return { door, grants, messages, seats, advance, begin, prove, directory };
}

describe("A portal of independent installations", () => {
  it("knows every origin from an operator, never from an email or a link", () => {
    const config = cloudConfig(settings);
    expect(config.spaces[0]?.origin).toBe("https://north.plik.chat");
    expect(
      memberConfig(
        { PLIK_CLOUD_URL: root, PLIK_CLOUD_SECRET: key },
        "https://north.plik.chat"
      )?.cloud
    ).toBe(root);
    expect(memberConfig({}, "https://independent.example.com")).toBeUndefined();
    expect(() =>
      memberConfig(
        { PLIK_CLOUD_URL: root, PLIK_CLOUD_SECRET: key },
        "https://other.test"
      )
    ).toThrow("Invalid Plik Cloud configuration");
    for (const space of [
      { ...other, id: "north" },
      { ...other, id: "-a" },
      { ...other, id: "bad/path" },
      { ...other, name: "a\n" },
      { ...other, secret: key },
      { ...other, secret: "123" },
      { ...other, origin: "https://elsewhere.example.org" },
    ]) {
      expect(() =>
        cloudConfig({ ...settings, spaces: [first, space] })
      ).toThrow("Invalid Plik Cloud configuration");
    }
    expect(() =>
      cloudConfig({ ...settings, origin: "http://plik.chat" })
    ).toThrow("Invalid Plik Cloud configuration");
  });

  it("keeps the space names and roles until the code is proved and never sends a stamp or key to the client", async () => {
    setLang("pt");
    const { door, messages, grants, begin } = setup();
    const { flow, code } = await begin();
    expect(messages).toHaveLength(1);
    expect(door.pending(flow)).toStrictEqual({ email, resendIn: 60 });
    await expect(door.prove("z".repeat(43), code)).resolves.toStrictEqual({
      error: "gone",
    });
    const got = await door.prove(flow, code);
    if (!("selection" in got)) {
      throw new Error("refused");
    }
    expect(got.spaces).toStrictEqual([
      {
        id: "north",
        name: "North",
        origin: "https://north.plik.chat",
        role: "member",
      },
      {
        id: "south",
        name: "South",
        origin: "https://south.plik.chat",
        role: "member",
      },
    ]);
    expect(door.pending(flow)).toBeUndefined();
    await expect(door.prove(flow, code)).resolves.toStrictEqual({
      error: "gone",
    });
    await expect(door.open(got.selection, "extra")).resolves.toBeUndefined();
    await expect(door.open(flow, "north")).resolves.toBeUndefined();
    expect(grants).toStrictEqual([]);
    const twice = await Promise.all([
      door.open(got.selection, "north"),
      door.open(got.selection, "north"),
    ]);
    expect(twice.filter(Boolean)).toHaveLength(1);
    await expect(door.open(got.selection, "south")).resolves.toMatchObject({
      ticket: admission,
    });
    expect(grants).toStrictEqual(["north", "south"]);
  });

  it("discards a proof in flight when another tab starts over or the code expires", async () => {
    const { door, begin, advance } = setup();
    const a = await begin();
    const proof = door.prove(a.flow, a.code);
    door.ask({ ...request, flow: a.flow, email: "other@example.org" });
    await expect(proof).resolves.toStrictEqual({ error: "gone" });
    const b = await begin();
    const late = door.prove(b.flow, b.code);
    advance(600_001);
    await expect(late).resolves.toStrictEqual({ error: "gone" });
  });

  it("keeps the other space after an unavailable or refused ticket without treating the failed one as open", async () => {
    const { door, prove, directory } = setup();
    const failed = await prove();
    const { issue } = directory;
    directory.issue = async () => await Promise.reject(new Error("offline"));
    await expect(door.open(failed.selection, "north")).rejects.toThrow(
      "offline"
    );
    expect(door.list(failed.selection)?.map((s) => s.id)).toStrictEqual([
      "south",
    ]);
    directory.issue = async () => {
      await Promise.resolve(undefined);
    };
    const changed = await prove();
    await expect(
      door.open(changed.selection, "north")
    ).resolves.toBeUndefined();
    expect(door.list(changed.selection)?.map((s) => s.id)).toStrictEqual([
      "south",
    ]);
    directory.issue = issue;
    await expect(door.open(failed.selection, "south")).resolves.toMatchObject({
      ticket: admission,
    });
    expect(door.resume(failed.selection, "north")).toBeUndefined();
    expect(door.resume(failed.selection, "south")).toMatchObject({
      name: other.name,
    });
  });

  it("never lists a reactivated or newly assigned account and checks access again when opening", async () => {
    const { door, begin, seats } = setup();
    const { flow, code } = await begin();
    seats.set("north", "z".repeat(43));
    const got = await door.prove(flow, code);
    if (!("selection" in got)) {
      throw new Error("refused");
    }
    expect(got.spaces.map((s) => s.id)).toStrictEqual(["south"]);
    seats.clear();
    await expect(door.open(got.selection, "south")).resolves.toBeUndefined();
  });

  it("answers uniformly for strangers and limits resends, requests and guesses", async () => {
    const { door, advance, begin, messages } = setup();
    const nobody = door.ask({ ...request, email: "unknown@example.org" });
    expect(nobody).toMatchObject({ resendIn: 60, expiresIn: 600 });
    await door.settle();
    expect(messages).toHaveLength(0);
    const { flow, code } = await begin();
    expect(door.ask({ ...request, flow })).toMatchObject({ flow });
    expect(messages).toHaveLength(1);
    const guesses = await Promise.all(
      [1, 2, 3, 4, 5].map(async () => await door.prove(flow, "x"))
    );
    expect(guesses).toStrictEqual(
      [4, 3, 2, 1, 0].map((left) => ({ error: "code", left }))
    );
    await expect(door.prove(flow, code)).resolves.toStrictEqual({
      error: "gone",
    });
    for (let i = 0; i < 4; i += 1) {
      advance(61_000);
      door.ask(request);
    }
    expect(door.ask(request)).toHaveProperty("retryIn");
  });

  it("also limits requests over the day across hourly windows", () => {
    const { door, advance } = setup();
    for (let hour = 0; hour < 2; hour += 1) {
      for (let i = 0; i < 5; i += 1) {
        expect(door.ask(request)).toHaveProperty("flow");
      }
      advance(3_600_001);
    }
    expect(door.ask(request)).toHaveProperty("retryIn");
    advance(24 * 3_600_000);
    expect(door.ask(request)).toHaveProperty("flow");
  });

  it("expires both a code and a choice and can discard a browser's selection", async () => {
    const { door, advance, begin, prove } = setup();
    const { flow, code } = await begin();
    advance(600_001);
    await expect(door.prove(flow, code)).resolves.toStrictEqual({
      error: "gone",
    });
    const choice = await prove();
    advance(600_001);
    await expect(door.open(choice.selection, "north")).resolves.toBeUndefined();
    const again = await prove();
    door.forget(again.selection);
    expect(door.list(again.selection)).toBeUndefined();
  });

  it("isolates an unavailable space and never grants it from a cached list", async () => {
    const { door, directory, begin } = setup();
    const { flow, code } = await begin();
    const { lookup } = directory;
    directory.lookup = async (space, addr) => {
      if (space.id === "south") {
        throw new Error("unavailable");
      }
      return await lookup(space, addr);
    };
    const got = await door.prove(flow, code);
    if (!("selection" in got)) {
      throw new Error("refused");
    }
    expect(got.spaces.map((s) => s.id)).toStrictEqual(["north"]);
    await expect(door.open(got.selection, "south")).resolves.toBeUndefined();
  });
});
