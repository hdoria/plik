// Enter in the page of a mini app, as what goes around it (src/shared/mini-app-kit.ts) hears it before the app does. The
// whole of it, with the window and its question, in a real browser: test/mini-app-enter-browser.test.ts.
import { runInNewContext } from "node:vm";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { MINI_APP_BRIDGE } from "../src/shared/mini-app-kit";

let page: EventTarget;
const heard = vi.fn<() => void>();
beforeEach(() => {
  heard.mockClear();
  page = new EventTarget();
  runInNewContext(MINI_APP_BRIDGE, {
    URLSearchParams,
    addEventListener: page.addEventListener.bind(page),
    document: { documentElement: { dataset: {} } },
    location: { search: "" },
    window: {},
  });
  // The app's own, which comes after it.
  page.addEventListener("keydown", heard);
  page.addEventListener("keyup", heard);
});

// Whether the browser would go on with the key, and press the button.
const key = (type: string, name: string, repeat = false): boolean =>
  page.dispatchEvent(
    Object.assign(new Event(type, { cancelable: true }), { key: name, repeat })
  );

describe("Enter in the page of a mini app", () => {
  it("does nothing when it was down before the page had the focus, until it is let go", () => {
    expect(key("keydown", "Enter", true)).toBeFalsy();
    expect(key("keydown", "Enter", true)).toBeFalsy();
    // Nor does the app hear it let go: a field may send with that.
    key("keyup", "Enter");
    expect(heard).not.toHaveBeenCalled();
    expect(key("keydown", "Enter")).toBeTruthy();
    key("keyup", "Enter");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("does nothing after a question took the focus and gave it back", () => {
    expect(key("keydown", "Enter")).toBeTruthy();
    page.dispatchEvent(new Event("blur"));
    expect(key("keydown", "Enter", true)).toBeFalsy();
    expect(heard).toHaveBeenCalledOnce();
  });

  it("repeats when it was pressed there, and so does any other key", () => {
    expect(key("keydown", "Enter")).toBeTruthy();
    expect(key("keydown", "Enter", true)).toBeTruthy();
    page.dispatchEvent(new Event("blur"));
    expect(key("keydown", "ArrowDown", true)).toBeTruthy();
    expect(heard).toHaveBeenCalledTimes(3);
  });
});
