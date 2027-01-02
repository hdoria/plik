import { describe, expect, it } from "vitest";

import { everyFile, filesIn, FileShelf, inALine } from "../ConversationFiles";
import { MessageIndex } from "../MessageIndex";
import { Artifact, Author, Message } from "../Models";

// The same cases as the iPhone's (ConversationFilesTests.swift).
const file = (id: string, messageId: string | null, more: object = {}): Artifact =>
  new Artifact({ conversationId: "c", id, messageId, name: `${id}.pdf`, ...more });
const message = (id: string, at: number, files: string[] = [], more: object = {}): Message =>
  new Message({ at, attachments: files.map((f) => file(f, id)), author: Author.Person("p"), conversationId: "c", id, ...more });
const ids = (files: readonly Artifact[]): string[] => files.map(({ id }) => id);

describe("every file there is", () => {
  it("comes once, the list's first and as its message says", () => {
    const listed = [file("a", "m1", { conversationId: null }), file("b", null)];
    const all = everyFile(listed, [file("c", "m2"), file("a", "m1")]);
    expect(ids(all)).toStrictEqual(["a", "b", "c"]);
    expect(all[0]?.conversationId).toBe("c");
  });

  it("is the list itself on a server whose messages bring none", () => {
    const listed = [file("b", null), file("a", "m1")];
    expect(everyFile(listed, new MessageIndex().files)).toBe(listed);
  });

  it("is put together again only when one of them comes, changes or goes", () => {
    const index = new MessageIndex();
    const shelf = new FileShelf();
    const listed: Artifact[] = [];
    const changed = (): [boolean, string[]] => [shelf.put(listed, index.files), ids(shelf.files)];
    index.put(message("m1", 1, ["a", "b"]));
    expect(changed()).toStrictEqual([true, ["a", "b"]]);
    index.put(message("m2", 2));
    index.put(message("m1", 1, ["a", "b"], { text: "better" }));
    index.remove(["m2"]);
    expect(changed()).toStrictEqual([false, ["a", "b"]]);
    index.put(message("m3", 3, ["z"]));
    expect(changed()).toStrictEqual([true, ["z", "a", "b"]]);
    index.put(message("m1", 4, ["a", "b"]));
    expect(changed()).toStrictEqual([true, ["a", "b", "z"]]);
    index.put(message("m1", 1, ["b"], { filesRemoved: 1 }));
    expect(changed()).toStrictEqual([true, ["z", "b"]]);
    index.put(message("m3", 3, ["z"], { deleted: true }));
    expect(changed()).toStrictEqual([true, ["b"]]);
    index.remove(["m1"]);
    expect(changed()).toStrictEqual([true, []]);
  });

  it("is of the messages that were already here too, the last one first", () => {
    const here = [message("m1", 1, ["a"]), message("m3", 3, ["c"]), message("m2", 2)];
    const index = new MessageIndex(new Map(here.map((m) => [m.id, m])));
    expect(ids(index.files)).toStrictEqual(["c", "a"]);
  });
});

it("a conversation's are only its own, the last first", () => {
  const files = [
    file("old", "m1", { createdAt: 1 }),
    file("other", "m2", { conversationId: "d", createdAt: 5 }),
    file("new", "m1", { createdAt: 3 }),
    // An older server may not say the conversation: its message does.
    file("its", "m1", { conversationId: null, createdAt: 2 }),
    file("lost", "gone", { conversationId: null }),
    file("none", null, { conversationId: null }),
  ];
  const here = new Map([["m1", message("m1", 1)]]);
  const of = (id: string): string[] => ids(filesIn(files, id, (m) => here.get(m) ?? null));
  expect([of("c"), of("d")]).toStrictEqual([["new", "its", "old"], ["other"]]);
});

it("where only a line fits, a message is its words, or its first file", () => {
  const files = [file("plan_1", "m", { title: " " }), file("b", "m")];
  const line = (text: string, of = files): string => inALine(message("m", 1, [], { text }), of);
  expect([line("**Here**\nit is"), line(" \n "), line("", [])]).toStrictEqual(["Here it is", "plan_1.pdf", ""]);
  expect(line("", [file("b", "m", { title: "The plan" })])).toBe("The plan");
});
