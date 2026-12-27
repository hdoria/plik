// Safari on an iPhone tells each tap as a first click, so the page counts them by
// where and when they fall. A second tap at the same place does not answer what
// came up there. One on the next row, which was there all along, does: rows may be
// closer to each other than the two taps of a finger.
import { parseHTML } from "linkedom";
import { act, useState } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AGAIN, fingerOf, LATER } from "./helpers/finger";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
// One button under the other, 28 pixels high with 8 between them. A window opens
// over them, with its own at the same places.
const ROW = 36;
const HEIGHT = 28;
const rows = (over: Element | null): Element[] =>
  [...document.querySelectorAll("button")].filter(
    (el) => el.closest("dialog") === over
  );
const topOf = (el: Element): number =>
  rows(el.closest("dialog")).indexOf(el) * ROW;
const seenAt = (_: number, y: number): Element | null =>
  rows(document.querySelector("dialog")).find(
    (el) => y >= topOf(el) && y < topOf(el) + HEIGHT
  ) ?? null;
Object.assign(document, { elementFromPoint: seenAt, oninput: null });
Object.assign(window.HTMLElement.prototype, {
  getBoundingClientRect(this: Element) {
    const top = topOf(this);
    return {
      bottom: top + HEIGHT,
      height: HEIGHT,
      left: 0,
      right: 200,
      top,
      width: 200,
    };
  },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  window,
});
const { createRoot } = await import("react-dom/client");
const { ownClick } = await import("../src/renderer/src/repeat-click");
const finger = fingerOf({ document, window });

const answered = vi.fn<(id: string) => void>();
// What waits for the person. `leaves`: whether what is answered goes at once, or
// only when the server says so. `opens`: what opens the window, which closes with
// its first button.
const List = ({
  isOpen = false,
  leaves = true,
  opens,
}: {
  isOpen?: boolean;
  leaves?: boolean;
  opens?: string;
}): ReactNode => {
  const [items, setItems] = useState(["a", "b", "c", "d"]);
  const [open, setOpen] = useState(isOpen);
  const answer = (id: string): void => {
    answered(id);
    if (id === opens) {
      setOpen(true);
    } else if (leaves) {
      setItems(items.filter((item) => item !== id));
    }
  };
  return (
    <>
      {items.map((id) => (
        <button
          key={id}
          onClick={ownClick(() => {
            answer(id);
          })}
          type="button"
        >
          {id}
        </button>
      ))}
      {open && (
        <dialog>
          <button
            onClick={ownClick(() => {
              setOpen(false);
            })}
            type="button"
          >
            close
          </button>
          <button
            onClick={ownClick(() => {
              answered("sure");
            })}
            type="button"
          >
            sure
          </button>
        </dialog>
      )}
    </>
  );
};

let root: Root;
const show = async (page: ReactNode): Promise<void> => {
  await act(async () => {
    root.render(page);
    await Promise.resolve();
  });
};
const click = async (el: Element, says: object): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), says)
    );
    await Promise.resolve();
  });
};
// In the middle of a row, on whatever is there by then.
const placeOf = (row: number) => ({
  clientX: 100,
  clientY: row * ROW + HEIGHT / 2,
});
const press = async (
  row: number,
  after: number,
  { down = 0, pointer = "touch" } = {}
): Promise<void> => {
  const place = placeOf(row);
  place.clientY += down;
  const el = seenAt(place.clientX, place.clientY)!;
  await click(el, finger(el, after, place, pointer));
};
// Beside a button: the press is of what is around it, and Safari gives the click to
// the button.
const pressBeside = async (row: number, after: number): Promise<void> => {
  const place = { ...placeOf(row), clientY: row * ROW + HEIGHT + 2 };
  expect(seenAt(place.clientX, place.clientY)).toBeNull();
  const says = finger(document.querySelector("#root")!, after, place);
  await click(rows(null)[row]!, says);
};
const ids = (): string[] => answered.mock.calls.map(([id]) => id);

beforeEach(() => {
  answered.mockClear();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

describe("A double tap", () => {
  it("answers one, and leaves what came up to its place", async () => {
    await show(<List />);
    await press(0, LATER);
    await press(0, AGAIN, { down: 10 });
    await press(0, AGAIN);
    expect(ids()).toStrictEqual(["a"]);
    await press(0, LATER);
    expect(ids()).toStrictEqual(["a", "b"]);
  });

  it("answers one that stays where it is", async () => {
    await show(<List leaves={false} />);
    await press(0, LATER);
    await press(0, AGAIN);
    expect(ids()).toStrictEqual(["a"]);
  });

  it.each([
    { leaves: false, what: "one that stays" },
    { leaves: true, what: "one that leaves" },
  ])("answers $what once, with the first tap beside it", async ({ leaves }) => {
    await show(<List leaves={leaves} />);
    await pressBeside(0, LATER);
    await press(0, AGAIN);
    expect(ids()).toStrictEqual(["a"]);
  });

  it("does not answer one that moved to the place of the next", async () => {
    await show(<List />);
    await press(0, LATER);
    // Where b was, c is by now.
    await press(1, AGAIN);
    expect(ids()).toStrictEqual(["a"]);
  });

  it("answers nothing in the window it opened", async () => {
    await show(<List opens="a" />);
    await press(0, LATER);
    await press(1, AGAIN);
    expect(ids()).toStrictEqual(["a"]);
    await press(1, LATER);
    expect(ids()).toStrictEqual(["a", "sure"]);
  });

  it("answers nothing under the window it closed", async () => {
    await show(<List isOpen />);
    await press(0, LATER);
    expect(document.querySelector("dialog")).toBeNull();
    // It was there all along, but not in sight.
    await press(1, AGAIN);
    expect(ids()).toStrictEqual([]);
    await press(1, LATER);
    expect(ids()).toStrictEqual(["b"]);
  });
});

describe("Taps of their own", () => {
  it("answer rows close to each other, one after the other", async () => {
    await show(<List leaves={false} />);
    await press(0, LATER);
    for (const row of [1, 2, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- One tap after the other, as the person's.
      await press(row, AGAIN);
    }
    expect(ids()).toStrictEqual(["a", "b", "c", "b"]);
  });

  it("answer the row above, which stays as the one below leaves", async () => {
    await show(<List />);
    await press(2, LATER);
    await press(1, AGAIN);
    expect(ids()).toStrictEqual(["c", "b"]);
  });

  it("answer rows far from each other", async () => {
    await show(<List />);
    await press(0, LATER);
    await press(2, AGAIN);
    expect(ids()).toStrictEqual(["a", "d"]);
  });
});

describe("What is not a tap", () => {
  it("is counted by the browser, with a mouse", async () => {
    await show(<List />);
    await press(0, LATER, { pointer: "mouse" });
    await press(0, AGAIN, { pointer: "mouse" });
    expect(ids()).toStrictEqual(["a", "b"]);
    await click(seenAt(0, 0)!, { ...placeOf(0), detail: 2 });
    expect(ids()).toStrictEqual(["a", "b"]);
  });

  // Enter, Space and the code count no click.
  it("answers right after a double tap, from the keyboard", async () => {
    await show(<List />);
    await press(0, LATER);
    await press(0, AGAIN);
    await click(seenAt(0, 0)!, { clientX: 0, clientY: 0, detail: 0 });
    expect(ids()).toStrictEqual(["a", "b"]);
  });

  // It says it is a first click, at the middle of the button, with no press.
  it("answers where a double tap was, from a spoken command", async () => {
    await show(<List />);
    await press(0, LATER);
    await press(0, AGAIN);
    expect(ids()).toStrictEqual(["a"]);
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 5000);
    await click(seenAt(0, 0)!, { ...placeOf(0), detail: 1 });
    await click(seenAt(0, 0)!, { ...placeOf(0), detail: 1 });
    expect(ids()).toStrictEqual(["a", "b", "c"]);
  });
});
