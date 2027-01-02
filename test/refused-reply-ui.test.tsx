// A reply in a thread that the server refuses, since the thread is gone: the page
// says so, and what was written and attached stays in the field, to be copied or
// sent again. The real field and store, with the server replaced at the RPC boundary.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { draftFor } from "../src/renderer/src/composer-drafts";
import { setServed } from "../src/renderer/src/served";
import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";

const { window, document } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
class Watch {
  readonly disconnect = vi.fn<() => void>();
  readonly observe = vi.fn<() => void>();
  readonly unobserve = vi.fn<() => void>();
}
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: Watch,
  document,
  matchMedia: () => ({ matches: false }),
  window,
});
Object.assign(window, { tucano: {} });

const { server } = vi.hoisted(() => ({
  server: { refusal: "", sent: [] as unknown[] },
}));
type Answers = { [M in Method]?: (params: Params<M>) => Result<M> };
const answers: Answers = {
  sendMessage: (params) => {
    server.sent.push(params);
    if (server.refusal !== "") {
      throw new Error(server.refusal);
    }
  },
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    return await Promise.resolve(answer(params!));
  },
}));
const { createRoot } = await import("react-dom/client");
const { Composer } =
  await import("../src/renderer/src/components/Conversation");
const { dismissToast, getState } = await import("../src/renderer/src/store");

const THREAD = "root-of-the-thread";
const TEXT = "Here is the invoice";
const PDF = { data: "JVBERi0=", mime: "", name: "invoice.pdf", url: "" };

let root: Root;
const send = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector(".composer__send")!
      .dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    await expect.poll(() => draftFor(THREAD).read().sending).toBeFalsy();
  });
};
const left = (): { files: string[]; text: string } => {
  const { items, text } = draftFor(THREAD).read();
  return { files: items.map(({ name }) => name), text };
};
const told = (): string[] => getState().toasts.map(({ text }) => text);

beforeEach(async () => {
  setLang("en");
  setServed({ postgres: { methods: ["snapshot", "sendMessage"] } });
  Object.assign(server, { refusal: "", sent: [] });
  root = createRoot(document.querySelector("#root")!);
  await act(async () => {
    root.render(
      <Composer
        conversationId="seeds"
        members={[]}
        placeholder="Reply"
        threadId={THREAD}
      />
    );
    draftFor(THREAD).setText(TEXT);
    draftFor(THREAD).setItems([PDF]);
    await Promise.resolve();
  });
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    for (const { id } of getState().toasts) {
      dismissToast(id);
    }
    await Promise.resolve();
  });
  draftFor(THREAD).setItems([]);
  draftFor(THREAD).setText("");
  setServed({});
});

describe("a reply in a thread that is gone", () => {
  it("says so, and keeps the words and the file until it goes", async () => {
    const why = L("core.postgresChat.threadUnavailable");
    server.refusal = why;
    await send();
    expect(server.sent).toHaveLength(1);
    expect(server.sent[0]).toMatchObject({
      conversationId: "seeds",
      files: [{ name: PDF.name }],
      text: TEXT,
      threadId: THREAD,
    });
    expect(left()).toStrictEqual({ files: [PDF.name], text: TEXT });
    expect(document.querySelector("textarea")?.value).toBe(TEXT);
    expect(told()).toStrictEqual([
      `${L("ui.store.iCouldntSendTheMessage")} ${why}`,
    ]);

    // Sent again as it is, it is the same send, and it leaves once it goes.
    server.refusal = "";
    await send();
    expect(server.sent[1]).toStrictEqual(server.sent[0]);
    expect(left()).toStrictEqual({ files: [], text: "" });
  });
});
