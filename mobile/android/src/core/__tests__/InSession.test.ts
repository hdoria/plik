import { describe, expect, test, vi } from "vitest";

import { InOrder, inSession } from "../InSession";

/** What was asked before signing out says nothing to the next session. The iPhone's core has the same cases. */
describe("asked in a session", () => {
  test("ends well for who is still here, and a refusal is theirs to hear", async () => {
    await expect(
      inSession(
        () => 1,
        async () => await Promise.resolve(null)
      )
    ).resolves.toBeTruthy();
    await expect(
      inSession(
        () => 1,
        async () => await Promise.reject(new Error("late"))
      )
    ).rejects.toThrow("late");
  });

  test.each([
    ["taken", async () => await Promise.resolve(null)],
    ["refused", async () => await Promise.reject(new Error("late"))],
  ])("%s after signing out, says nothing", async (_what, end) => {
    let visit = 1;
    const asked = inSession(
      () => visit,
      async () => {
        visit += 1;
        await end();
      }
    );
    await expect(asked).resolves.toBeFalsy();
  });
});

describe("asked in order", () => {
  test("each goes once the one before ended, also when that one failed", async () => {
    const calls = new InOrder();
    const went: string[] = [];
    let fail = (_: Error): void => {
      // Set as the first one goes.
    };
    const first = calls.run(async () => {
      went.push("first");
      return await new Promise<boolean>((_, no) => {
        fail = no;
      });
    });
    const second = calls.run(async () => {
      went.push("second");
      return await Promise.resolve(true);
    });
    await vi.waitFor(() => {
      expect(went).toStrictEqual(["first"]);
    });
    fail(new Error("late"));
    await expect(first).rejects.toThrow("late");
    await expect(second).resolves.toBeTruthy();
    expect(went).toStrictEqual(["first", "second"]);
  });

  test("none goes after one that ended signed out", async () => {
    const calls = new InOrder();
    const next = vi.fn<() => Promise<boolean>>(
      async () => await Promise.resolve(true)
    );
    const ended = [
      calls.run(async () => await Promise.resolve(false)),
      calls.run(next),
      calls.run(next),
    ];
    await expect(Promise.all(ended)).resolves.toStrictEqual([
      false,
      false,
      false,
    ]);
    expect(next).not.toHaveBeenCalled();
  });
});
