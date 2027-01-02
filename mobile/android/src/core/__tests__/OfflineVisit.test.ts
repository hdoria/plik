import { expect, test, vi } from "vitest";

import { OfflineVisit } from "../OfflineVisit";

test.each([false, true])(
  "a picker return protects the copy only after confirmation (confirmed %s)",
  (confirmed) => {
    const first = new OfflineVisit("a", vi.fn());
    expect(first.confirm()).toBe(true);
    first.stop();
    const otherDiscarded = vi.fn();
    const elsewhere = new OfflineVisit("b", otherDiscarded);
    elsewhere.watch();
    const discard = vi.fn();
    const next = new OfflineVisit("a", discard);
    next.watch();
    if (confirmed) {
      expect(next.confirm()).toBe(true);
    }
    const erase = vi.fn();
    first.signOut(erase);
    first.signOut(erase);
    expect(erase).toHaveBeenCalledTimes(confirmed ? 0 : 1);
    expect(discard).toHaveBeenCalledTimes(confirmed ? 0 : 1);
    expect(otherDiscarded).not.toHaveBeenCalled();
    expect(next.confirm()).toBe(true);
    const newer = vi.fn();
    first.signOut(newer);
    expect(newer).not.toHaveBeenCalled();
    next.signOut(newer);
    expect(newer).toHaveBeenCalledOnce();
    elsewhere.stop();
  }
);

test("a server replacement rejects old snapshots and sign-outs", () => {
  const old = new OfflineVisit("key", vi.fn());
  const next = new OfflineVisit("key", vi.fn());
  expect(old.confirm()).toBe(true);
  expect(next.confirm()).toBe(true);
  expect(old.confirm()).toBe(false);
  OfflineVisit.forget("key");
  const erase = vi.fn();
  next.signOut(erase);
  expect(erase).not.toHaveBeenCalled();
  expect(next.confirm()).toBe(false);
  expect(new OfflineVisit("key", vi.fn()).confirm()).toBe(true);
});

test("a disk error still invalidates queued work in the returning visit", () => {
  const old = new OfflineVisit("disk", vi.fn());
  const discard = vi.fn();
  const next = new OfflineVisit("disk", discard);
  next.watch();
  expect(() =>
    old.signOut(() => {
      throw new Error("Unavailable");
    })
  ).toThrow("Unavailable");
  expect(discard).toHaveBeenCalledOnce();
  expect(next.revoked).toBe(true);
  expect(next.confirm()).toBe(true);
  expect(next.revoked).toBe(false);
});
