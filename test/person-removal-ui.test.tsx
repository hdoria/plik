// Removing a person: whoever may erase desktops is reminded of those that
// person was in control of, and nothing about them keeps the access open.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { L } from "../src/shared/lang";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  window,
});

interface Asked {
  id: number;
  method: string;
  params?: Record<string, string>;
}
const taken = [
  { id: "id-of-Lia", name: "Lia" },
  { id: "id-of-Rui", name: "Rui" },
];
// What the server says to each method, and to each erasure by its agent.
let refuses: string[] = [];
let answers: unknown = taken;
const sent: string[] = [];
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id, method, params }: Asked): void => {
    const what = [method, ...Object.values(params ?? {})].join(" ");
    sent.push(what);
    const isRefused = refuses.some((one) => what.startsWith(one));
    const data = isRefused
      ? { error: `no to ${method}`, id }
      : { id, result: method === "desksTaken" ? answers : undefined };
    queueMicrotask(() => {
      port.onmessage({ data });
    });
  },
};
Object.assign(window, {
  tucano: {
    connect: () => {
      const event = new window.Event("message");
      const data = "core:port";
      Object.assign(event, { data, ports: [port], source: window });
      window.dispatchEvent(event);
    },
  },
});

const { createRoot } = await import("react-dom/client");
const { usePersonRemoval } = await import("../src/renderer/src/person-removal");
const { answerQuestion, questionNow } =
  await import("../src/renderer/src/confirm");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

const bruno = { id: "bruno", name: "Bruno", role: "admin" as const };
const ERASES = ["eraseDesk id-of-Lia", "eraseDesk id-of-Rui"];

function Screen({ isAdministrator }: { isAdministrator: boolean }): ReactNode {
  const { dialog, remove } = usePersonRemoval(isAdministrator);
  return (
    <div>
      <button
        onClick={() => {
          remove(bruno);
        }}
        type="button"
      >
        Remove
      </button>
      {dialog}
    </div>
  );
}

let root: Root;
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const press = async (label: string): Promise<void> => {
  const found = [...document.querySelectorAll("button")].find(
    ({ textContent }) => textContent === label
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  await act(async () => {
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
};
const asks = async (isAdministrator = true): Promise<void> => {
  await act(async () => {
    root.render(<Screen isAdministrator={isAdministrator} />);
    await Promise.resolve();
  });
  await press("Remove");
};
const dialog = (): string =>
  document.querySelector('[role="dialog"]')?.textContent ?? "";
const toasts = (): string[] => getState().toasts.map(({ text }) => text);
const says = async (isSure: boolean): Promise<string | undefined> => {
  const question = questionNow();
  if (question === null) {
    throw new Error("nothing was asked");
  }
  answerQuestion(question, isSure);
  await settle();
  return question.body;
};

beforeEach(async () => {
  refuses = [];
  answers = taken;
  sent.length = 0;
  setServed({
    postgres: { methods: ["desksTaken", "eraseDesk", "removePerson"] },
  });
  await connect(vi.fn<() => void>());
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

describe("removing a person", () => {
  it("says which desktops they were in control of, and that erasing takes everybody's", async () => {
    await asks();
    expect(dialog()).toContain("Lia");
    expect(dialog()).toContain("Rui");
    expect(dialog()).toContain(L("ui.personRemoval.erases"));
    await press(L("ui.dialogs.cancel"));
    expect(dialog()).toBe("");
    expect(sent).toStrictEqual(["desksTaken bruno"]);
  });

  it("leaves the desktops unless asked to erase them", async () => {
    await asks();
    await press(L("ui.personRemoval.keep"));
    expect(sent.slice(1)).toStrictEqual(["removePerson bruno"]);
  });

  it("ends the access before it erases them", async () => {
    await asks();
    await press(L("ui.personRemoval.erase"));
    expect(sent.slice(1)).toStrictEqual(["removePerson bruno", ...ERASES]);
  });

  it("erases nothing of somebody who wasn't removed", async () => {
    refuses = ["removePerson"];
    await asks();
    await press(L("ui.personRemoval.erase"));
    expect(sent.slice(1)).toStrictEqual(["removePerson bruno"]);
    expect(toasts()).toContain("no to removePerson");
  });

  it("says which ones weren't erased", async () => {
    refuses = ["eraseDesk id-of-Rui"];
    await asks();
    await press(L("ui.personRemoval.erase"));
    expect(toasts()).toContain(
      L("ui.personRemoval.notErased", { agents: "Rui", name: "Bruno" })
    );
  });

  it("asks as before when there is none", async () => {
    answers = [];
    await asks();
    expect(dialog()).toBe("");
    await expect(says(false)).resolves.toBe(L("ui.peopleRoles.removeBody"));
    expect(sent).toStrictEqual(["desksTaken bruno"]);
    await press("Remove");
    await says(true);
    expect(sent.slice(2)).toStrictEqual(["removePerson bruno"]);
  });

  it("removes them also when nobody knows, and says so", async () => {
    refuses = ["desksTaken"];
    await asks();
    await expect(says(true)).resolves.toContain(L("ui.personRemoval.unread"));
    expect(sent.slice(1)).toStrictEqual(["removePerson bruno"]);
  });

  it("doesn't ask the server for who may erase none", async () => {
    await asks(false);
    await expect(says(true)).resolves.toBe(L("ui.peopleRoles.removeBody"));
    expect(sent).toStrictEqual(["removePerson bruno"]);
  });
});
