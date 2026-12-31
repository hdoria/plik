// What a message field says of the attachments that the page's reload took from it (src/renderer/src/composer-drafts.ts):
// how many there were comes back with the text, on the field they were in and to the account that attached them. The tab
// keeps the number alone, never a name or a byte. How the field says it, in a browser: test/lost-attachments-browser.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MessageDraft } from "../src/renderer/src/components/Attachments";
import type { State } from "../src/renderer/src/store";
import { MESSAGE_ATTACHMENTS } from "../src/shared/message-attachments";
import { MAX_FILE_BYTES } from "../src/shared/types";

const kept = new Map<string, string>();
vi.stubGlobal("sessionStorage", {
  getItem: (key: string) => kept.get(key) ?? null,
  removeItem: (key: string) => {
    kept.delete(key);
  },
  setItem: (key: string, value: string) => {
    kept.set(key, value);
  },
});
vi.stubGlobal("window", { tucano: {} });
// A file is read when the test says so.
const reads: (() => void)[] = [];
vi.stubGlobal(
  "FileReader",
  class {
    onload: (() => void) | undefined;
    result = "";
    readAsDataURL(): void {
      this.result = "data:text/csv;base64,YQ==";
      reads.push(() => this.onload?.());
    }
  }
);
let you = "ana";
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return { ...real, getState: (): State => ({ ...real.getState(), you }) };
});

type Drafts = typeof import("../src/renderer/src/composer-drafts");
let drafts: Drafts;
// The page as it comes back: nothing of it but what the tab kept.
const freshPage = async (): Promise<void> => {
  vi.resetModules();
  drafts = await import("../src/renderer/src/composer-drafts");
};
const reload = async (): Promise<void> => {
  drafts.keepForReload();
  await freshPage();
};
const field = (key = "planning"): MessageDraft => drafts.draftFor(key);

const PICTURE = {
  data: "cGljdHVyZQ==",
  mime: "image/png",
  name: "receipt-of-may.png",
  url: "data:image/png;base64,cGljdHVyZQ==",
};
const SHEET = {
  data: "c2hlZXQ=",
  mime: "text/csv",
  name: "sales-of-may.csv",
  size: 5,
  url: "",
};
const fileOf = (size = 3): File =>
  new File([new Uint8Array(size)], "budget.csv", { type: "text/csv" });
const attached = (key?: string): void => {
  field(key).setItems([PICTURE, SHEET]);
};

beforeEach(async () => {
  kept.clear();
  reads.length = 0;
  you = "ana";
  await freshPage();
});

describe("the attachments that a reload takes from a message", () => {
  it("come back as a number, with the text", async () => {
    field().setText("The numbers of May");
    attached();
    await reload();
    expect(field().read()).toMatchObject({
      items: [],
      lost: 2,
      text: "The numbers of May",
    });
  });

  it("are told also where nothing was written", async () => {
    attached();
    await reload();
    expect(field().read()).toMatchObject({ items: [], lost: 2, text: "" });
  });

  it("leave nothing of the files in the tab, not even a name", () => {
    field().setText("The numbers of May");
    attached();
    drafts.keepForReload();
    const [text] = kept.values();
    expect(JSON.parse(text!)).toHaveProperty("drafts", {
      planning: { lost: 2, text: "The numbers of May" },
    });
    for (const of of [PICTURE, SHEET]) {
      expect(text).not.toContain(of.name);
      expect(text).not.toContain(of.data);
      expect(text).not.toContain(of.mime);
    }
  });

  it("aren't told of a message that had none", async () => {
    field().setText("No files here");
    drafts.keepForReload();
    expect(JSON.parse([...kept.values()][0]!)).toHaveProperty("drafts", {
      planning: { text: "No files here" },
    });
    await freshPage();
    expect(field().read()).toMatchObject({ lost: 0, text: "No files here" });
    expect(field("empty").read().lost).toBe(0);
  });

  it("are told in the field they were in, a thread's too", async () => {
    attached("thread");
    field("planning").setText("Another message");
    await reload();
    expect(field("planning").read().lost).toBe(0);
    expect(field("thread").read().lost).toBe(2);
  });

  it("are told to the account that attached them alone", async () => {
    attached();
    drafts.keepForReload();
    you = "bia";
    await freshPage();
    expect(field().read().lost).toBe(0);
    you = "ana";
    expect(field().read().lost).toBe(0);
  });

  it("aren't told once this device was signed out", async () => {
    attached();
    drafts.keepForReload();
    drafts.forgetComposerDrafts();
    expect(kept.size).toBe(0);
    attached();
    await reload();
    expect(field().read().lost).toBe(0);
  });

  it("are still told after another reload, until something is done", async () => {
    attached();
    await reload();
    await reload();
    expect(field().read().lost).toBe(2);
    field().setLost(0);
    await reload();
    expect(field().read().lost).toBe(0);
  });

  it("count a file and a picture that were still being read", async () => {
    field().setItems([PICTURE]);
    const picture = new File(["picture"], "logo.png", { type: "image/png" });
    void field().add([fileOf(), picture], undefined, MESSAGE_ATTACHMENTS);
    expect(field().read().items).toHaveLength(1);
    await reload();
    expect(field().read().lost).toBe(3);
  });

  it("don't count a file twice, nor one that was refused", async () => {
    const adding = field().add(
      [fileOf(), fileOf(MESSAGE_ATTACHMENTS.bytes + 1)],
      undefined,
      MESSAGE_ATTACHMENTS
    );
    expect(field().kept()).toStrictEqual({ lost: 1, text: "" });
    await vi.waitFor(() => {
      reads.shift()!();
    });
    await adding;
    expect(field().read().items).toHaveLength(1);
    expect(field().kept()).toStrictEqual({ lost: 1, text: "" });
    const many = Array.from({ length: MESSAGE_ATTACHMENTS.count + 1 }, () =>
      fileOf()
    );
    void field().add(many, undefined, MESSAGE_ATTACHMENTS);
    expect(field().kept()).toStrictEqual({ lost: 1, text: "" });
  });

  it("count a file on its way to the server's disk, and not once it is a line of the text", async () => {
    let arrive: ((path: string) => void) | undefined;
    const adding = field().add(
      [fileOf(), fileOf(MAX_FILE_BYTES + 1)],
      async () => {
        const path = await new Promise<string>((resolve) => {
          arrive = resolve;
        });
        return path;
      }
    );
    expect(field().kept()).toStrictEqual({ lost: 2, text: "" });
    await vi.waitFor(() => {
      reads.shift()!();
    });
    await vi.waitFor(() => {
      expect(arrive).toBeDefined();
    });
    // The other one goes with the message by now.
    expect(field().read().items).toHaveLength(1);
    expect(field().kept()).toStrictEqual({ lost: 2, text: "" });
    arrive!("/uploads/budget.csv");
    await adding;
    expect(field().kept()).toMatchObject({ lost: 1 });
    expect(field().read().text).toContain("/uploads/budget.csv");
  });

  it("take no number from the tab that isn't one", async () => {
    for (const lost of ["2", -1, 0.5, null, {}]) {
      you = "ana";
      attached();
      drafts.keepForReload();
      const [key, text] = [...kept][0]!;
      kept.set(key, text.replace('"lost":2', `"lost":${JSON.stringify(lost)}`));
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await freshPage();
      expect(field().read().lost).toBe(0);
    }
  });
});

// What is ticked in the field, and when: test/lost-message-choices-ui.test.tsx.
describe("the choices for one message that a reload takes from it", () => {
  it("come back as their kind, in their own field and never ticked", async () => {
    field().setText("Compare the contracts");
    field().setTicked(["personalDocs", "files"]);
    field("thread").setTicked(["searchWeb"]);
    await reload();
    expect(field().read()).toMatchObject({
      lost: 0,
      lostChoices: ["files", "personalDocs"],
      text: "Compare the contracts",
    });
    expect(field("thread").read().lostChoices).toStrictEqual(["searchWeb"]);
    expect(field("empty").read().lostChoices).toStrictEqual([]);
    field().forgetLost();
    expect(field().kept()).toStrictEqual({ text: "Compare the contracts" });
  });

  it("are told to the account that ticked them alone, and not once this device was signed out", async () => {
    field().setTicked(["searchWeb"]);
    drafts.keepForReload();
    you = "bia";
    await freshPage();
    expect(field().read().lostChoices).toStrictEqual([]);
    you = "ana";
    field().setTicked(["searchWeb"]);
    drafts.keepForReload();
    drafts.forgetComposerDrafts();
    expect(kept.size).toBe(0);
    field().setTicked(["searchWeb"]);
    await reload();
    expect(field().read().lostChoices).toStrictEqual([]);
  });

  it("are nothing when the tab says anything else", async () => {
    for (const [said, are] of [
      ["files", []],
      [{ files: true }, []],
      [[["files"], "contract.pdf", 1, null], []],
      [["searchWeb", "searchWeb"], ["searchWeb"]],
    ]) {
      field().setText("Compare the contracts");
      field().setTicked(["files"]);
      drafts.keepForReload();
      const [key, text] = [...kept][0]!;
      kept.set(key, text.replace('["files"]', JSON.stringify(said)));
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await freshPage();
      expect(field().read()).toMatchObject({
        lostChoices: are,
        text: "Compare the contracts",
      });
      field().forgetLost();
    }
  });

  it("aren't told of a message that went, but of one ticked meanwhile", async () => {
    field().setText("Compare the contracts");
    field().setTicked(["files"]);
    await field().send(async () => await Promise.resolve(true));
    expect(field().kept()).toStrictEqual({ text: "" });
    field().setText("And these");
    field().setTicked(["files"]);
    await field().send(async () => {
      field().setTicked(["files"]);
      return await Promise.resolve(true);
    });
    expect(field().kept()).toStrictEqual({ lostChoices: ["files"], text: "" });
  });
});

describe("what a reload took, once told", () => {
  beforeEach(async () => {
    field().setText("The numbers of May");
    attached();
    await reload();
  });

  it("goes when something is attached: picked, dropped, pasted or copied from an answer", async () => {
    const adding = field().add([fileOf()], undefined, MESSAGE_ATTACHMENTS);
    expect(field().read().lost).toBe(2);
    await vi.waitFor(() => {
      reads.shift()!();
    });
    await adding;
    expect(field().read().lost).toBe(0);

    await reload();
    expect(field().read().lost).toBe(1);
    field().addImages([PICTURE]);
    expect(field().read().lost).toBe(0);
  });

  it("goes when what is attached becomes a line of the text", async () => {
    await field().add([fileOf(MAX_FILE_BYTES + 1)], async () => {
      const path = await Promise.resolve("/uploads/budget.csv");
      return path;
    });
    expect(field().read()).toMatchObject({ items: [], lost: 0 });
  });

  it("stays when what is attached is refused", async () => {
    await field().add(
      [fileOf(MESSAGE_ATTACHMENTS.bytes + 1)],
      undefined,
      MESSAGE_ATTACHMENTS
    );
    expect(field().read().note).not.toBe("");
    expect(field().read().lost).toBe(2);
    field().addImages([]);
    expect(field().read().lost).toBe(2);
  });

  it("goes with the text erased, and stays while it is written", () => {
    field().setText("The numbers of May, by");
    field().setText((text) => `${text} shop`);
    expect(field().read().lost).toBe(2);
    field().setText("");
    expect(field().read().lost).toBe(0);
  });

  it("goes with the message sent, and stays when it didn't go", async () => {
    await field().send(async () => await Promise.resolve(false));
    expect(field().read().lost).toBe(2);
    await field().send(async () => await Promise.resolve(true));
    expect(field().read()).toMatchObject({ lost: 0, text: "" });
  });

  it("doesn't make another send of one that got no answer", async () => {
    const ids: string[] = [];
    const unanswered = async (
      _text: string,
      _uploads: unknown,
      id: string
    ): Promise<boolean> => {
      ids.push(id);
      return await Promise.resolve(false);
    };
    field().setText("The numbers of May");
    attached();
    await field().send(unanswered);
    await reload();
    await reload();
    expect(field().read().lost).toBe(2);
    attached();
    await field().send(unanswered);
    expect(ids[1]).toBe(ids[0]);
  });
});
