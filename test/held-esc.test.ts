// The rest of an Esc held down is for nobody on the page (src/renderer/src/held-esc.ts). In the app itself, in a real
// browser: test/held-esc-browser.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hearEscOnce } from "../src/renderer/src/held-esc";

const hears = vi.fn<(key: unknown) => void>();
const press = (key: string, repeat = false): boolean =>
  window.dispatchEvent(
    Object.assign(new Event("keydown", { cancelable: true }), { key, repeat })
  );
// At this time, as the keyboard says it.
const pressAt = (timeStamp: number, isComposing = false): boolean =>
  window.dispatchEvent(
    Object.defineProperties(new Event("keydown", { cancelable: true }), {
      isComposing: { value: isComposing },
      key: { value: "Escape" },
      timeStamp: { value: timeStamp },
    })
  );

describe("an Esc held down", () => {
  beforeEach(() => {
    hears.mockClear();
    vi.stubGlobal("window", new EventTarget());
    hearEscOnce();
    // Heard as early as a window hears it, but after.
    window.addEventListener(
      "keydown",
      ({ key }) => {
        hears(key);
      },
      true
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is heard once, and a new one again", () => {
    expect(press("Escape")).toBeTruthy();
    expect(hears).toHaveBeenCalledExactlyOnceWith("Escape");
    // Nor does the browser act on the rest: it would clear a search.
    expect(press("Escape", true)).toBeFalsy();
    expect(press("Escape", true)).toBeFalsy();
    expect(hears).toHaveBeenCalledOnce();
    expect(press("Escape")).toBeTruthy();
    expect(hears).toHaveBeenCalledTimes(2);
  });

  it("is one when a Mac says it twice to give up on an accent", () => {
    // The field hears it, and sees that it is the keyboard's.
    expect(pressAt(10, true)).toBeTruthy();
    expect(hears).toHaveBeenCalledOnce();
    expect(pressAt(10)).toBeFalsy();
    expect(hears).toHaveBeenCalledOnce();
    expect(pressAt(20)).toBeTruthy();
    expect(hears).toHaveBeenCalledTimes(2);
    // With nothing being composed, no other is taken for the same one.
    expect(pressAt(20)).toBeTruthy();
    expect(hears).toHaveBeenCalledTimes(3);
    // And so with the next accent.
    expect(pressAt(30, true)).toBeTruthy();
    expect(pressAt(30)).toBeFalsy();
    expect(hears).toHaveBeenCalledTimes(4);
  });

  it.each(["ArrowDown", "Backspace", "Enter", " ", "a"])(
    "leaves %j alone, held down or not",
    (key) => {
      expect(press(key)).toBeTruthy();
      expect(press(key, true)).toBeTruthy();
      expect(hears).toHaveBeenCalledTimes(2);
    }
  );
});
