// The boxes of "Member defaults" in People and roles change at the click. A list
// asked for before a click may come after it: the box stays as it was left until
// a list that has the click in it comes (#1784). Two clicks go out at once, each
// with its number, by which the server keeps to the last one (#1788).
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import type { Permission } from "../src/shared/administration";
import { L } from "../src/shared/lang";
import { FAILED } from "../src/shared/rpc";
import type { Method } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: {
    getItem: () => null,
    removeItem: vi.fn<() => void>(),
    setItem: vi.fn<() => void>(),
  },
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  Node: window.Node,
  window,
});

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const BIA: Person = { about: "", id: "bia", name: "Bia", role: "member" };
let now: Partial<State> = {};
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T =>
      select({ ...real.getState(), ...now }),
  };
});

// ---------- the server ----------

const CHANNELS = "create_channels";
const COMPUTERS = "use_computers";
let members: Permission[] = [];
let reader = ANA;
interface Change {
  add: Permission[];
  remove: Permission[];
}
const save = ({ add, remove }: Change): void => {
  members = [...members.filter((p) => !remove.includes(p)), ...add];
};
// What was asked, in order, until it is answered. A list says what held when it
// was asked for, however late it comes.
interface Asked {
  answer: (data: object) => void;
  change: Change;
  id: number;
  list: object;
  method: Method;
}
let asked: Asked[] = [];
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (one: { id: number; method: Method; params?: Change }): void => {
    const { id, method, params } = one;
    asked.push({
      answer: (data) => {
        port.onmessage({ data: { ...data, id } });
      },
      change: params ?? { add: [], remove: [] },
      id,
      list: structuredClone({
        access: {
          id: reader.id,
          permissions: ["manage_members"],
          role: reader.role,
          roles: [],
        },
        members,
        people: now.people,
        roles: [],
      }),
      method,
    });
  },
};
const arrive = (): void => {
  const event = new window.Event("message");
  Object.assign(event, { data: "core:port", ports: [port], source: window });
  window.dispatchEvent(event);
};
Object.assign(window, { tucano: { connect: arrive } });
const waiting = (method: Method): Asked[] =>
  asked.filter((one) => one.method === method);
const take = (method: Method, place: number): Asked => {
  const one = waiting(method).at(place);
  if (one === undefined) {
    throw new Error(`nothing of ${method} is waiting`);
  }
  asked = asked.filter((other) => other !== one);
  return one;
};

const { flushSync } = await import("react-dom");
const { createRoot } = await import("react-dom/client");
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

// ---------- the page ----------

let root: Root;
const during = async (what: () => void): Promise<void> => {
  await act(async () => {
    what();
    await vi.advanceTimersByTimeAsync(0);
  });
};
const FIRST = 0;
const LAST = -1;
type Place = typeof FIRST | typeof LAST;
// A list comes, of those that wait: the one asked for first or last.
const listComes = async (place: Place = LAST): Promise<void> => {
  await during(() => {
    const { answer, list } = take("peopleAndRoles", place);
    answer({ result: list });
  });
};
const REASON = "That is the owner's to change.";
const refused = async (place: Place = FIRST): Promise<void> => {
  await during(() => {
    take("setMemberPermissions", place).answer({
      code: "not-allowed",
      error: REASON,
    });
  });
};
// Someone comes, goes or changes: the page hears of it, and asks for the list.
const news = async (...list: Person[]): Promise<void> => {
  now = { ...now, people: list.length > 0 ? list : [ANA, { ...BIA }] };
  await during(() => {
    flushSync(() => {
      root.render(<PeopleRolesPage />);
    });
  });
};
// The server saves the change of a click and says so, and then every page hears
// of it.
const saved = async (place: Place = FIRST): Promise<void> => {
  await during(() => {
    const { answer, change } = take("setMemberPermissions", place);
    save(change);
    answer({ result: null });
  });
  await news();
};
const LABEL = {
  [CHANNELS]: "ui.peopleRoles.permCreateChannels",
  [COMPUTERS]: "ui.peopleRoles.permUseComputers",
} as const;
type Box = keyof typeof LABEL;
const box = (which: Box): HTMLInputElement => {
  const group = document.querySelector(
    `[role="group"][aria-label="${L("ui.peopleRoles.memberDefaults")}"]`
  );
  const label = [...(group?.querySelectorAll("label") ?? [])].find(
    (one) => one.textContent === L(LABEL[which])
  );
  const input = label?.querySelector("input");
  if (input === null || input === undefined) {
    throw new Error(`no box for ${which}`);
  }
  return input;
};
const isOn = (which: Box): boolean => box(which).checked;
// As a browser does: the box changes, and then the page hears of the click.
const click = async (which: Box): Promise<void> => {
  await during(() => {
    const input = box(which);
    input.checked = !input.checked;
    input.click();
  });
};
const said = (): string[] => getState().toasts.map((one) => one.text);

beforeEach(async () => {
  vi.useFakeTimers();
  now = {
    agents: [],
    invitesRev: 0,
    people: [ANA, BIA],
    ready: true,
    you: ANA.id,
  };
  reader = ANA;
  members = ["post", CHANNELS, COMPUTERS];
  asked = [];
  await connect(vi.fn<() => void>());
  setServed({
    postgres: {
      methods: ["peopleAndRoles", "setMemberPermissions"],
      timeZone: "UTC",
    },
  });
  root = createRoot(document.querySelector("#root")!);
  await news(ANA, BIA);
  await listComes();
});
afterEach(async () => {
  await during(() => {
    root.unmount();
  });
  // The words on the page go by themselves.
  await vi.runAllTimersAsync();
  setServed({});
  vi.useRealTimers();
});

describe("a box, after the click", () => {
  it("stays as it was left when a list asked for before the click comes after it", async () => {
    await news();
    expect(isOn(CHANNELS)).toBeTruthy();
    await click(CHANNELS);
    expect(isOn(CHANNELS)).toBeFalsy();
    await listComes();
    expect(isOn(CHANNELS)).toBeFalsy();
    await saved();
    expect(isOn(CHANNELS)).toBeFalsy();
    await listComes();
    expect(isOn(CHANNELS)).toBeFalsy();
  });

  it("stays when that list comes right behind the server's answer", async () => {
    await news();
    await click(CHANNELS);
    await during(() => {
      const change = take("setMemberPermissions", FIRST);
      const { answer, list } = take("peopleAndRoles", FIRST);
      save(change.change);
      change.answer({ result: null });
      answer({ result: list });
    });
    expect(isOn(CHANNELS)).toBeFalsy();
    await listComes();
    expect(isOn(CHANNELS)).toBeFalsy();
  });

  it("stays as the second click left it, with a list from between the two", async () => {
    await click(CHANNELS);
    await saved();
    await click(CHANNELS);
    expect(isOn(CHANNELS)).toBeTruthy();
    // It says off, as the first click left it.
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
    await saved();
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
    expect(members).toContain(CHANNELS);
  });

  it("stays as the last click left it when the answers come in the opposite order", async () => {
    await click(CHANNELS);
    await click(CHANNELS);
    await during(() => {
      // Both saved, in order. Only the first one's answer is late.
      for (const { change } of waiting("setMemberPermissions")) {
        save(change);
      }
      take("setMemberPermissions", LAST).answer({ result: null });
    });
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
    await during(() => {
      take("setMemberPermissions", FIRST).answer({ result: null });
    });
    expect(isOn(CHANNELS)).toBeTruthy();
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
  });

  it("goes out at once, numbered after the one before it, which has no answer yet", async () => {
    await click(CHANNELS);
    await click(CHANNELS);
    await click(COMPUTERS);
    const sent = waiting("setMemberPermissions");
    expect(sent.map((one) => one.change)).toStrictEqual([
      { add: [], remove: [CHANNELS] },
      { add: [CHANNELS], remove: [] },
      { add: [], remove: [COMPUTERS] },
    ]);
    const [first = 0, second = 0, third = 0] = sent.map((one) => one.id);
    expect(first).toBeLessThan(second);
    expect(second).toBeLessThan(third);
  });

  it("stays as the last click left it when the server got that one first", async () => {
    await click(CHANNELS);
    await click(CHANNELS);
    await saved(LAST);
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
    // The first click comes late: it changes nothing, and is answered as any other.
    await during(() => {
      take("setMemberPermissions", FIRST).answer({ result: null });
    });
    expect(isOn(CHANNELS)).toBeTruthy();
    await news();
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
    expect(said()).toStrictEqual([]);
  });

  it("stays while another box, clicked after it, is already saved", async () => {
    await click(CHANNELS);
    await click(COMPUTERS);
    await saved(LAST);
    // It has the second click and not the first, still on its way.
    await listComes();
    expect([isOn(CHANNELS), isOn(COMPUTERS)]).toStrictEqual([false, false]);
    await saved();
    await listComes();
    expect([isOn(CHANNELS), isOn(COMPUTERS)]).toStrictEqual([false, false]);
    expect(members).toStrictEqual(["post"]);
  });
});

describe("a change the server refuses", () => {
  it("goes back at once, with the reason, and leaves the other box alone", async () => {
    await click(CHANNELS);
    await click(COMPUTERS);
    await refused();
    expect(said()).toStrictEqual([REASON]);
    expect([isOn(CHANNELS), isOn(COMPUTERS)]).toStrictEqual([true, false]);
    await saved();
    await listComes();
    expect([isOn(CHANNELS), isOn(COMPUTERS)]).toStrictEqual([true, false]);
  });

  it("goes back to the click before it, saved and in no list yet", async () => {
    await click(CHANNELS);
    await saved();
    await click(CHANNELS);
    await refused();
    expect(isOn(CHANNELS)).toBeFalsy();
    await listComes();
    expect(isOn(CHANNELS)).toBeFalsy();
  });

  it("goes back to what the server has now, and not to an older list", async () => {
    await click(CHANNELS);
    // Taken away elsewhere meanwhile, and the news of it got lost.
    save({ add: [], remove: [CHANNELS] });
    await refused();
    await listComes();
    expect(isOn(CHANNELS)).toBeFalsy();
  });
});

describe("a change with no answer", () => {
  it.each([true, false])(
    "waits for the list to say whether it was made (%s)",
    async (made) => {
      await click(CHANNELS);
      await during(() => {
        const { answer, change } = take("setMemberPermissions", FIRST);
        if (made) {
          save(change);
        }
        answer({ transport: 502 });
      });
      expect(said()).toStrictEqual([L("ui.rpc.changeNotConfirmed")]);
      expect(isOn(CHANNELS)).toBeFalsy();
      await listComes();
      expect(isOn(CHANNELS)).toBe(!made);
    }
  );
});

test.each([true, false])(
  "waits for the list after a server failure that may have saved the change (%s)",
  async (made) => {
    await click(CHANNELS);
    await during(() => {
      const { answer, change } = take("setMemberPermissions", FIRST);
      if (made) {
        save(change);
      }
      answer({ code: FAILED, error: "Could not finish the update." });
    });
    expect(said()).toStrictEqual([L("ui.rpc.changeNotConfirmed")]);
    expect(isOn(CHANNELS)).toBeFalsy();
    await listComes();
    expect(isOn(CHANNELS)).toBe(!made);
  }
);

describe("what someone changes elsewhere", () => {
  it("shows in the other boxes while a click is on its way", async () => {
    await click(CHANNELS);
    save({ add: [], remove: [COMPUTERS] });
    await news();
    await listComes();
    expect([isOn(CHANNELS), isOn(COMPUTERS)]).toStrictEqual([false, false]);
  });

  it("shows in the same box once the click is in a list", async () => {
    await click(CHANNELS);
    await saved();
    await listComes();
    save({ add: [CHANNELS], remove: [] });
    await news();
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
  });

  it("shows in the same box also when no news of it comes", async () => {
    await click(CHANNELS);
    await during(() => {
      const { answer, change } = take("setMemberPermissions", FIRST);
      save(change);
      // Undone on another device before the answer, and the news got lost.
      save({ add: [CHANNELS], remove: [] });
      answer({ result: null });
    });
    await listComes();
    expect(isOn(CHANNELS)).toBeTruthy();
  });

  it("takes the boxes from who is no longer the owner", async () => {
    await click(CHANNELS);
    reader = { ...ANA, role: "admin" };
    await news(reader, BIA);
    await listComes();
    expect(box(CHANNELS).disabled).toBeTruthy();
    await refused();
    expect(isOn(CHANNELS)).toBeTruthy();
  });
});
