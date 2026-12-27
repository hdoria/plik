// Enter and Space held down on a Select. Both open it and pick in it, and it
// takes the focus as it opens and gives it back once something is picked: the
// browser repeats the key wherever the focus is by then, so one press could open
// the list, pick the first option and open it again. The other lists and menus are
// in held-enter-ui.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ComponentProps, ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = vi.fn<() => void>();
    observe = vi.fn<() => void>();
  },
  cancelAnimationFrame: vi.fn<() => void>(),
  // The next frame comes at once.
  requestAnimationFrame: (draw: () => void): number => {
    draw();
    return 0;
  },
  window,
});
Object.assign(window, { innerHeight: 800, innerWidth: 1280 });
Object.assign(document, { oninput: null });

// linkedom keeps no focus and lays nothing out: what has the focus here, as in a
// browser, and a place for the button.
let focused: Element | undefined;
const focusOn = (el: Element): void => {
  focused = el;
};
Object.assign(window.HTMLElement.prototype, {
  focus(this: HTMLElement) {
    focusOn(this);
  },
  getBoundingClientRect: () => ({
    bottom: 136,
    height: 36,
    left: 100,
    right: 300,
    top: 100,
    width: 200,
  }),
});
const active = (): Element =>
  focused?.isConnected === true ? focused : document.body;
Object.defineProperty(document, "activeElement", { get: active });

const { createRoot } = await import("react-dom/client");
const { Modal } = await import("../src/renderer/src/components/Modal");
const { Select } = await import("../src/renderer/src/components/Select");

let root: Root;
const doing = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};

interface Held {
  isComposing?: boolean;
  repeat?: boolean;
}
const eventOf = (type: string, key?: string, held: Held = {}): Event =>
  Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), {
    key,
    ...held,
  });
const hear = async (event: Event, on: EventTarget): Promise<void> => {
  await doing(() => {
    on.dispatchEvent(event);
  });
};
const write = async (into: Element, text: string): Promise<void> => {
  // linkedom gives a field without a type none, and React hears only a text one.
  into.setAttribute("type", "text");
  // Past what React keeps of the field, or it hears no change.
  Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )!.set!.call(into, text);
  await hear(eventOf("input"), into);
};

// The button that Space went down on: the browser presses it as Space comes up.
let sunk: Element | undefined;
// A key, and what a browser does with it when the page doesn't refuse it. An open
// window (Modal) hears it first, and may keep it from the page. What has the focus
// hears it next: a button is pressed, at once with Enter and once it is let go
// with Space, and a field writes the space.
const press = async (key: string, held: Held = {}): Promise<void> => {
  const first = eventOf("keydown", key, held);
  const kept = vi.spyOn(first, "stopPropagation");
  await hear(first, window);
  if (kept.mock.calls.length > 0) {
    return;
  }
  const heard = eventOf("keydown", key, held);
  const on = active();
  await hear(heard, on);
  if (first.defaultPrevented || heard.defaultPrevented) {
    return;
  }
  if (on.matches("button") && key === "Enter") {
    await hear(eventOf("click"), on);
  }
  if (on.matches("button") && key === " ") {
    sunk = on;
  }
  if (on.matches("input") && key === " ") {
    await write(on, `${on.value} `);
  }
};
const letGo = async (key: string): Promise<void> => {
  await hear(eventOf("keyup", key), window);
  const pressed = sunk;
  sunk = undefined;
  if (key === " " && pressed !== undefined && pressed === active()) {
    await hear(eventOf("click"), pressed);
  }
};
// An odd number of times: a list that closed and opened again, or an option ticked
// and unticked, would look as if nothing had happened.
const holdOn = async (key: string): Promise<void> => {
  await press(key, { repeat: true });
  await press(key, { repeat: true });
  await press(key, { repeat: true });
};

const trigger = (): HTMLElement => document.querySelector(".select__trigger")!;
const isOpen = (): boolean => document.querySelector(".select__menu") !== null;
const marked = (): string | undefined =>
  document.querySelector(".is-active")?.textContent;
const filter = (): HTMLInputElement =>
  document.querySelector(".select__search input")!;

const picks = vi.fn<(picked: string | string[] | null) => void>();
const heardOutside = vi.fn<(key: string) => void>();
const stay = (): void => {
  /* Nothing closes it. */
};
const onPage = (list: ReactNode): ReactNode => list;
const inWindow = (list: ReactNode): ReactNode => (
  <Modal title="Rotina" onClose={stay}>
    {list}
  </Modal>
);
const show = async (
  props: Partial<ComponentProps<typeof Select>>,
  around = onPage
): Promise<void> => {
  await doing(() => {
    root.render(
      around(
        <div
          role="presentation"
          onKeyDown={(event) => {
            heardOutside(event.key);
          }}
        >
          <Select
            aria-label="Agente"
            options={["Ana", "Bia", "Caio"]}
            onChange={picks}
            onValuesChange={picks}
            {...props}
          />
        </div>
      )
    );
  });
  trigger().focus();
};

beforeEach(() => {
  focused = undefined;
  sunk = undefined;
  picks.mockClear();
  heardOutside.mockClear();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await letGo("Enter");
  await doing(() => {
    root.unmount();
  });
});

const PLACES = [
  { around: onPage, place: "on a page" },
  { around: inWindow, place: "in a window" },
];
const ONE = { name: "a list", picked: "Ana", props: {} };
const FILTERED = {
  name: "a list with a filter",
  picked: "Ana",
  props: { searchable: true },
};
const SEVERAL = {
  name: "a list of several",
  picked: ["Ana"],
  props: { multiple: true },
};
const SEVERAL_FILTERED = {
  name: "a list of several with a filter",
  picked: ["Ana"],
  props: { multiple: true, searchable: true },
};
const ENTER = { key: "Enter", named: "Enter" };
const SPACE = { key: " ", named: "Space" };
// In a filter, Space is written.
const WAYS = PLACES.flatMap((place) =>
  [
    { ...ONE, ...ENTER },
    { ...ONE, ...SPACE },
    { ...FILTERED, ...ENTER },
    { ...SEVERAL, ...ENTER },
    { ...SEVERAL, ...SPACE },
    { ...SEVERAL_FILTERED, ...ENTER },
  ].map((way) => ({ ...way, ...place }))
);

describe.each(WAYS)(
  "$named on $name, $place",
  ({ around, key, picked, props }) => {
    beforeEach(async () => {
      await show(props, around);
      await press(key);
    });

    it("picks nothing while it is held since it opened it", async () => {
      expect(isOpen()).toBeTruthy();
      expect(active()).not.toBe(trigger());
      await holdOn(key);
      await letGo(key);
      expect(picks).not.toHaveBeenCalled();
      expect(isOpen()).toBeTruthy();
      await press(key);
      expect(picks).toHaveBeenCalledExactlyOnceWith(picked);
    });

    it("picks once, however long it is held", async () => {
      await letGo(key);
      await press(key);
      await holdOn(key);
      await letGo(key);
      expect(picks).toHaveBeenCalledExactlyOnceWith(picked);
    });

    it("doesn't close it when the focus is still on its button", async () => {
      trigger().focus();
      await holdOn(key);
      await letGo(key);
      expect(isOpen()).toBeTruthy();
      expect(picks).not.toHaveBeenCalled();
    });
  }
);

describe.each(WAYS.filter((way) => way.picked === "Ana"))(
  "the $named that picked on $name, $place",
  ({ around, key, props }) => {
    it("doesn't open it again until it is pressed again", async () => {
      await show(props, around);
      await press(key);
      await letGo(key);
      await press(key);
      expect(active()).toBe(trigger());
      await holdOn(key);
      expect(isOpen()).toBeFalsy();
      await letGo(key);
      expect(isOpen()).toBeFalsy();
      await press(key);
      expect(isOpen()).toBeTruthy();
    });
  }
);

describe.each([ONE, FILTERED, SEVERAL, SEVERAL_FILTERED])(
  "the arrows on $name",
  ({ props }) => {
    it("open it, and go on through it while they are held", async () => {
      await show(props);
      await press("ArrowDown");
      expect(isOpen()).toBeTruthy();
      expect(marked()).toBe("Ana");
      await press("ArrowDown", { repeat: true });
      await press("ArrowDown", { repeat: true });
      expect(marked()).toBe("Caio");
      await press("ArrowUp");
      await press("ArrowUp", { repeat: true });
      expect(marked()).toBe("Ana");
      expect(picks).not.toHaveBeenCalled();
    });
  }
);

describe.each([FILTERED, SEVERAL_FILTERED])(
  "the filter of $name",
  ({ picked, props }) => {
    beforeEach(async () => {
      await show(props);
    });

    it("writes the spaces of a Space held down, and picks nothing", async () => {
      await press(" ");
      expect(active()).toBe(filter());
      await holdOn(" ");
      await letGo(" ");
      await press(" ");
      expect(filter().value).toBe("    ");
      expect(marked()).toBe("Ana");
      expect(picks).not.toHaveBeenCalled();
    });

    it("leaves its keys to a character being composed", async () => {
      await press("Enter");
      await letGo("Enter");
      heardOutside.mockClear();
      await press("ArrowDown", { isComposing: true });
      expect(marked()).toBe("Ana");
      // The one that ends it, and goes on without saying so.
      await press("Enter", { isComposing: true });
      await holdOn("Enter");
      await letGo("Enter");
      expect(picks).not.toHaveBeenCalled();
      await press("Escape", { isComposing: true });
      expect(active()).toBe(filter());
      // Nor are they for the page around it: its Esc closes something else.
      expect(heardOutside).not.toHaveBeenCalledWith("Escape");
      await press("Enter");
      expect(picks).toHaveBeenCalledExactlyOnceWith(picked);
    });
  }
);

describe("a letter on the button of a list", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens it on the first option with it, also held down", async () => {
    await show({});
    await press("c");
    await doing(() => {
      vi.runAllTimers();
    });
    expect(marked()).toBe("Caio");
    await holdOn("c");
    expect(marked()).toBe("Caio");
    expect(picks).not.toHaveBeenCalled();
  });
});
