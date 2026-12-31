import { beforeEach, describe, expect, it, vi } from "vitest";

import { relatedPictures } from "../src/core/postgres/file-change";
import { sourceText } from "../src/core/postgres/reply-documents";
import {
  changeMessage,
  forgetChanges,
  sendChange,
} from "../src/renderer/src/file-change";
import type { Change } from "../src/renderer/src/file-change";
import { callWithTimeout } from "../src/renderer/src/rpc";
import {
  NoAnswer,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import {
  AGENT_FILES,
  FILES_CHOSEN,
  FILES_OTHER_AGENTS,
} from "../src/shared/agent-files";
import { L, setLang } from "../src/shared/lang";

vi.mock(import("../src/renderer/src/rpc"));
const rpc = vi.mocked(callWithTimeout);
const file = {
  agentId: "",
  conversationId: "chat",
  createdAt: 1,
  id: "original",
  kind: "image" as const,
  messageId: "m",
  name: "plan.png",
  size: 1024,
  source: "anexo",
  title: "plan",
};
const change: Change = {
  agentId: "one",
  computer: false,
  pauseRevision: 8,
  file,
  handle: "lia",
  notes: [
    { text: "First", x: 0.25, y: 0.5 },
    { text: "Second", x: 0.7, y: 0.2 },
  ],
  threadId: "thread",
  viewer: "ana",
};
const image = {
  data: "YQ==",
  marks: file.id,
  mime: "image/png",
  name: "copy.png",
};
const offer = {
  agentId: "one",
  computer: false,
  paused: false,
  pauseRevision: 8,
  sent: false,
  supported: true,
  versions: [],
};
const editor = {
  current: () => true,
  unchanged: () => true,
  refresh: vi.fn<() => void>(),
};
const send = async () => await sendChange(change, image, editor);
beforeEach(() => {
  setLang("en");
  forgetChanges();
  rpc.mockReset();
  editor.refresh.mockReset();
});

describe("an explicit change request", () => {
  it("binds both marks and one allowed recipient to the selected version and thread", () => {
    const message = changeMessage(change, image);
    expect(message).toMatchObject({
      chosenComputer: false,
      pauseRevision: 8,
      chosenFiles: ["original"],
      images: [image],
      shareFiles: true,
      shareFilesWith: ["one"],
      threadId: "thread",
    });
    expect(message?.text).toMatch(
      /^@lia .*plan\.png.*\n\n1\. \(25%, 50%\) First\n2\. \(70%, 20%\) Second$/u
    );
  });

  it("refuses a missing drawing, a different version and excess bytes, even together", () => {
    expect(changeMessage(change)).toBeUndefined();
    expect(
      changeMessage(change, { ...image, marks: "second" })
    ).toBeUndefined();
    const full = { ...change, file: { ...file, size: AGENT_FILES.bytes } };
    expect(
      changeMessage(full, { ...image, data: "x".repeat(4 * 1024 * 1024 + 4) })
    ).toBeUndefined();
    expect(
      changeMessage(change, { ...image, data: "x".repeat(7 * 1024 * 1024) })
    ).toBeUndefined();
    expect(changeMessage({ ...change, notes: [] }, image)).toBeUndefined();
  });

  it("uses the line numbers in the chosen source, without pasting code in the instructions", () => {
    const message = changeMessage({
      ...change,
      file: { ...file, kind: "text", name: "report.py.txt" },
      notes: [
        { line: 7, text: "One" },
        { line: 14, text: "Two" },
      ],
    });
    expect(message?.text).toMatch(
      /report\.py\.txt.*line 7.*One\n.*line 14.*Two/u
    );
    expect(message?.chosenFiles).toStrictEqual([file.id]);
    expect(message?.images).toBeUndefined();
    expect(sourceText(Buffer.from("first\r\n\r\nthird"))).toBe(
      "first\n\nthird"
    );
    expect(sourceText(Buffer.from([255]))).toBeUndefined();
    expect(sourceText(Buffer.from([65, 0]))).toBeUndefined();
    expect(sourceText(Buffer.alloc(AGENT_FILES.text + 1, 65))).toBeUndefined();
  });

  it("does not join two threads by name or lose an explicitly renamed revision", () => {
    const first = { id: "a", name: "chart.png", parent: null, thread: "first" };
    const pictures = [
      first,
      { ...first, id: "b", thread: "second" },
      { ...first, id: "c" },
      { ...first, id: "d", name: "final.png", parent: "c" },
    ];
    expect(relatedPictures("a", pictures)).toStrictEqual(["a", "c", "d"]);
    expect(relatedPictures("b", pictures)).toStrictEqual(["b"]);
  });

  it("falls back to the same name and thread only when the marked picture is missing", () => {
    const first = { id: "b", name: "map.png", parent: null, thread: "first" };
    const pictures = [
      first,
      { ...first, id: "c", parent: "removed" },
      { ...first, id: "d", name: "chart.png", parent: "removed" },
      { ...first, id: "e", thread: "second", parent: "removed" },
      { ...first, id: "f", parent: "d" },
    ];
    expect(relatedPictures("c", pictures)).toStrictEqual(["b", "c"]);
    expect(relatedPictures("d", pictures)).toStrictEqual(["d", "f"]);
    expect(relatedPictures("e", pictures)).toStrictEqual(["e"]);
  });

  it("looks up a lost answer and does not repeat a committed send", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new NoAnswer())
      .mockResolvedValueOnce({ ...offer, sent: true });
    await expect(send()).resolves.toBeNull();
    expect(rpc.mock.calls.map(([, m]) => m)).toStrictEqual([
      "fileChange",
      "sendMessage",
      "fileChange",
    ]);
    expect(rpc.mock.calls[2]?.[2]).toStrictEqual(rpc.mock.calls[0]?.[2]);
  });

  it.each([
    ["initial", true],
    ["initial", false],
    ["recovery", true],
    ["recovery", false],
  ] as const)(
    "keeps a confirmed %s receipt and refreshes the next permission only while open (%s)",
    async (when, open) => {
      let current = true;
      if (when === "recovery") {
        rpc.mockResolvedValueOnce(offer).mockRejectedValueOnce(new NoAnswer());
      }
      rpc.mockImplementationOnce(async () => {
        current = open;
        return await Promise.resolve({
          ...offer,
          paused: true,
          pauseRevision: 9,
          sent: true,
          supported: false,
        });
      });
      await expect(
        sendChange(change, image, { ...editor, current: () => current })
      ).resolves.toBeNull();
      expect(editor.refresh).toHaveBeenCalledTimes(Number(open));
      expect(rpc.mock.calls.map(([, method]) => method)).toStrictEqual(
        when === "initial"
          ? ["fileChange"]
          : ["fileChange", "sendMessage", "fileChange"]
      );
    }
  );

  it("refreshes the next permission after an acknowledged write", async () => {
    rpc.mockResolvedValueOnce(offer).mockResolvedValueOnce(undefined);
    await expect(send()).resolves.toBeNull();
    expect(editor.refresh).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    "rechecks an uncertain write only on the same open draft (%s) and keeps its ID",
    async (open) => {
      let current = true;
      rpc
        .mockResolvedValueOnce(offer)
        .mockRejectedValueOnce(new NoAnswer())
        .mockImplementationOnce(async () => {
          current = open;
          return await Promise.resolve({
            ...offer,
            supported: false,
            paused: true,
          });
        });
      await expect(
        sendChange(change, image, { ...editor, current: () => current })
      ).rejects.toBeInstanceOf(NoAnswer);
      expect(editor.refresh).toHaveBeenCalledTimes(Number(open));
      expect(rpc).toHaveBeenCalledTimes(3);
      rpc.mockResolvedValueOnce({ ...offer, sent: true });
      await send();
      expect(rpc.mock.calls[3]?.[2]).toStrictEqual(rpc.mock.calls[0]?.[2]);
      expect(rpc).toHaveBeenCalledTimes(4);
    }
  );

  it("still reads the receipt after the marked copy changes the offer", async () => {
    let unchanged = true;
    rpc
      .mockResolvedValueOnce(offer)
      .mockImplementationOnce(async () => {
        unchanged = false;
        return await Promise.reject(new NoAnswer());
      })
      .mockResolvedValueOnce({ ...offer, sent: true });
    await expect(
      sendChange(change, image, { ...editor, unchanged: () => unchanged })
    ).resolves.toBeNull();
    expect(rpc.mock.calls[2]?.[2]).toStrictEqual(rpc.mock.calls[0]?.[2]);
  });

  it.each([true, false])(
    "never writes after the final read is superseded and only refreshes a current draft (%s)",
    async (open) => {
      let unchanged = true;
      rpc.mockImplementationOnce(async () => {
        unchanged = false;
        return await Promise.resolve(offer);
      });
      await expect(
        sendChange(change, image, {
          ...editor,
          current: () => open || unchanged,
          unchanged: () => unchanged,
        })
      ).resolves.toMatchObject({ scope: "offer" });
      expect(editor.refresh).toHaveBeenCalledTimes(Number(open));
      expect(rpc).toHaveBeenCalledOnce();
    }
  );

  it("never reads a receipt after the draft closes or refreshes it on a late refusal", async () => {
    let open = true;
    const draft = { ...editor, current: () => open, unchanged: () => open };
    const closeWith = (error: Error) => (): never => {
      open = false;
      throw error;
    };
    rpc
      .mockResolvedValueOnce(offer)
      .mockImplementationOnce(closeWith(new NoAnswer()));
    await expect(sendChange(change, image, draft)).rejects.toBeInstanceOf(
      NoAnswer
    );
    open = true;
    rpc
      .mockResolvedValueOnce(offer)
      .mockImplementationOnce(
        closeWith(new Refused("Expired", "change-resumed"))
      );
    await expect(sendChange(change, image, draft)).resolves.toStrictEqual({
      scope: "draft",
      text: "Expired",
    });
    expect(editor.refresh).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map(([, method]) => method)).toStrictEqual([
      "fileChange",
      "sendMessage",
      "fileChange",
      "sendMessage",
    ]);
  });

  it("refreshes once on a stale write when both pause events were missed", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new Refused("Expired", "change-resumed"));
    await expect(send()).resolves.toStrictEqual({
      scope: "draft",
      text: "Expired",
    });
    expect(editor.refresh).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("checks availability after a missed pause during the write, without resending", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new Refused("Paused", "change-paused"));
    await expect(send()).resolves.toStrictEqual({
      scope: "paused",
      text: "Paused",
    });
    expect(editor.refresh).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["change-paused", "paused"],
    ["change-resumed", "draft"],
    [FILES_OTHER_AGENTS, "draft"],
    [FILES_CHOSEN, "draft"],
  ] as const)(
    "rechecks %s on the same draft even after an intervening offer",
    async (code, scope) => {
      let unchanged = true;
      rpc.mockResolvedValueOnce(offer).mockImplementationOnce(async () => {
        unchanged = false;
        return await Promise.reject(new Refused("Review", code));
      });
      await expect(
        sendChange(change, image, { ...editor, unchanged: () => unchanged })
      ).resolves.toStrictEqual({ scope, text: "Review" });
      expect(editor.refresh).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenCalledTimes(2);
    }
  );

  it.each([true, false])(
    "refreshes a missed computer change to %s only after checking the receipt",
    async (computer) => {
      const changed = { ...offer, computer };
      const draft = { ...change, computer: !computer };
      rpc
        .mockResolvedValueOnce(changed)
        .mockResolvedValueOnce({ ...changed, sent: true });
      await expect(sendChange(draft, image, editor)).resolves.toStrictEqual({
        scope: "draft",
        text: L("shared.fileChange.computerChanged"),
      });
      expect(editor.refresh).toHaveBeenCalledOnce();
      await expect(sendChange(draft, image, editor)).resolves.toBeNull();
      expect(editor.refresh).toHaveBeenCalledTimes(2);
      expect(rpc.mock.calls.map(([, method]) => method)).toStrictEqual([
        "fileChange",
        "fileChange",
      ]);
    }
  );

  it("refreshes after a refused destination without automatically writing again", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new Refused("Choose again", FILES_CHOSEN));
    await expect(send()).resolves.toStrictEqual({
      scope: "draft",
      text: "Choose again",
    });
    expect(editor.refresh).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("ignores a late computer refusal after switching drafts", async () => {
    let open = true;
    rpc.mockResolvedValueOnce(offer).mockImplementationOnce(async () => {
      open = false;
      return await Promise.reject(new Refused("Choose again", FILES_CHOSEN));
    });
    await sendChange(change, image, {
      ...editor,
      current: () => open,
      unchanged: () => open,
    });
    expect(editor.refresh).not.toHaveBeenCalled();
  });

  it("refreshes instead of writing after a missed pause", async () => {
    rpc.mockResolvedValueOnce({
      ...offer,
      paused: true,
      pauseRevision: 9,
      supported: false,
    });
    await expect(send()).resolves.toStrictEqual({
      scope: "offer",
      text: L("ui.postgresAgents.paused"),
    });
    expect(editor.refresh).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("checks a confirmed receipt before rejecting an outdated pause revision", async () => {
    const resumed = { ...offer, pauseRevision: 10 };
    rpc
      .mockResolvedValueOnce(resumed)
      .mockResolvedValueOnce({ ...resumed, sent: true });
    const refresh = vi.fn<() => void>();
    const attempt = async () =>
      await sendChange(change, image, { ...editor, refresh });
    await expect(attempt()).resolves.toStrictEqual({
      scope: "draft",
      text: L("shared.fileChange.resumed"),
    });
    expect(refresh).toHaveBeenCalledOnce();
    await expect(attempt()).resolves.toBeNull();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls.map(([, method]) => method)).toStrictEqual([
      "fileChange",
      "fileChange",
    ]);
  });

  it("keeps a lost send through a temporarily inaccessible offer", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new NoAnswer())
      .mockRejectedValueOnce(new NoAnswer());
    await expect(send()).rejects.toBeInstanceOf(NoAnswer);
    expect(editor.refresh).toHaveBeenCalledOnce();
    rpc.mockResolvedValueOnce(null);
    await expect(send()).resolves.toMatchObject({ scope: "offer" });
    rpc.mockResolvedValueOnce({ ...offer, computer: true, sent: true });
    await expect(
      sendChange(
        { ...change, computer: true, handle: "renamed" },
        { ...image, data: "Yg==" },
        editor
      )
    ).resolves.toBeNull();
    const reads = rpc.mock.calls.filter(
      ([, method]) => method === "fileChange"
    );
    expect(reads).toHaveLength(4);
    for (const read of reads) {
      expect(read[2]).toStrictEqual(reads[0]?.[2]);
    }
    expect(rpc).toHaveBeenCalledTimes(5);
  });

  it("distinguishes new notes and positions from a lost request", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new NoAnswer())
      .mockRejectedValueOnce(new NoAnswer());
    await expect(send()).rejects.toBeInstanceOf(NoAnswer);
    rpc.mockResolvedValueOnce(offer).mockResolvedValueOnce(undefined);
    await sendChange(
      { ...change, notes: [{ x: 0.4, y: 0.7, text: "New" }] },
      image,
      editor
    );
    expect(rpc.mock.calls[3]?.[2]).not.toStrictEqual(rpc.mock.calls[0]?.[2]);
  });

  it("keeps the id on uncertainty and retires it on a refusal", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new NoAnswer())
      .mockResolvedValueOnce(offer);
    await expect(send()).rejects.toBeInstanceOf(NoAnswer);
    rpc
      .mockResolvedValueOnce(offer)
      .mockRejectedValueOnce(new RpcRejection("choose again"));
    await expect(send()).resolves.toStrictEqual({
      scope: "draft",
      text: "choose again",
    });
    rpc.mockResolvedValueOnce(offer).mockResolvedValueOnce(undefined);
    await send();
    expect(rpc.mock.calls[3]?.[2]).toStrictEqual(rpc.mock.calls[0]?.[2]);
    expect(rpc.mock.calls[5]?.[2]).not.toStrictEqual(rpc.mock.calls[0]?.[2]);
  });

  it("sends nothing after access ends or the model or the recipient changes", async () => {
    rpc
      .mockResolvedValueOnce(offer)
      .mockResolvedValueOnce({ ...offer, supported: false })
      .mockResolvedValueOnce({ ...offer, computer: true })
      .mockResolvedValueOnce({ ...offer, agentId: "other" });
    let live = true;
    await sendChange(change, image, {
      ...editor,
      unchanged: () => {
        const was = live;
        live = false;
        return was;
      },
    });
    await send();
    await send();
    await send();
    expect(rpc.mock.calls.map(([, m]) => m)).toStrictEqual([
      "fileChange",
      "fileChange",
      "fileChange",
      "fileChange",
    ]);
  });
});
