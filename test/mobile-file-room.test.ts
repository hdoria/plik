// The room the files of the chats take, and the way to free some, are said in the phone apps with the page's own words
// and sizes. It is here because the phones' suites don't run when only the page's texts change. What each app does is in
// its own tests (FileRoom.test.ts in mobile/android, FileRoomTests.swift in mobile/ios/Core) and, for the iPhone's
// screens, which have none, in what is read of them here.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// The sizes that the phone apps write too (RoomSize.test.ts there, and
// FileRoomTests.swift).
import SIZES from "../mobile/room-size-cases.json";
import { roomSize } from "../src/renderer/src/room-size";
import { inLang, L } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";

const read = (file: string): string =>
  readFileSync(new URL(`../mobile/${file}`, import.meta.url), "utf-8");
const parsed = (file: string): unknown => JSON.parse(read(file));
/** What `here` has under these keys, one inside the other. */
const under = (here: unknown, ...keys: string[]): unknown => {
  let value = here;
  for (const key of keys) {
    value = new Map(Object.entries(new Object(value))).get(key);
  }
  return value;
};
const iphone = parsed("ios/Tucano/Localizable.xcstrings");
const android = parsed("android/src/generated/strings.json");

const TEXT = "%@";
const NUMBER = "%lld";
/** Each text with what goes in it, as the apps write its place. */
const TEXTS: [string, Record<string, string>][] = [
  ["ui.attachmentRoom.title", {}],
  ["ui.attachmentRoom.about", {}],
  ["ui.attachmentRoom.usedOf", { limit: TEXT }],
  ["ui.attachmentRoom.left", { left: TEXT, percent: `${NUMBER}%` }],
  ["ui.attachmentRoom.full", {}],
  ["ui.attachmentRoom.who", {}],
  ["ui.attachmentRoom.whoAbout", { limit: TEXT }],
  ["ui.attachmentRoom.suspended", {}],
  ["ui.attachmentRoom.unseen", { size: TEXT }],
  ["ui.attachmentRoom.onlyOwner", {}],
  ["ui.attachmentRoom.team", {}],
  ["ui.attachmentRoom.teamAbout", {}],
  ["ui.attachmentRoom.free", {}],
  ["ui.attachmentRoom.freeOf", { name: TEXT }],
  ["ui.attachmentRoom.confirmTitle", { size: TEXT }],
  ["ui.attachmentRoom.confirm", {}],
  ["ui.attachmentRoom.noWayBack", { at: TEXT }],
  ["ui.attachmentRoom.freed", { size: TEXT }],
  ["ui.attachmentRoom.nothingLeft", {}],
  ["ui.attachmentRoom.mine", {}],
  ["ui.attachmentRoom.mineFull", {}],
  ["ui.attachmentRoom.largest", {}],
  ["ui.attachmentRoom.largestAbout", {}],
  ["ui.attachmentRoom.more", { more: NUMBER, name: TEXT }],
  ["ui.attachmentRoom.madeBy", { name: TEXT }],
  ["ui.conversation.agent3", {}],
  ["ui.roomNear.used", { percent: `${NUMBER}%` }],
  ["ui.roomNear.amount", { limit: TEXT, used: TEXT }],
];
/** How many files go is said in the singular too. */
const COUNTED: [string, Record<string, string>][] = [
  ["ui.attachmentRoom.confirmPerson", { name: TEXT, size: TEXT }],
  ["ui.attachmentRoom.confirmTeam", { size: TEXT }],
];

const SCREENS = ["FileRoom", "Store"] as const;
const written = {
  Android: ["android/src/screens/FileRoom.tsx", "android/src/app/Store.ts"].map(
    read
  ),
  iPhone: SCREENS.map((name) => read(`ios/Tucano/${name}.swift`)),
};
/** The apps name a text by its words in Portuguese. The iPhone writes in it, in each place, what goes there. */
const says = (text: string): void => {
  const words = text
    .split(/%@|%lld/u)
    .map((part) =>
      part
        .replaceAll("%%", "%")
        .replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)
    )
    .join(String.raw`\\\(.+?\)`);
  expect(written.iPhone.join("\n")).toMatch(new RegExp(`"${words}"`, "u"));
  expect(written.Android.join("\n")).toMatch(
    new RegExp(
      `\\bt?p?\\('${text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)}'`,
      "u"
    )
  );
};

describe("the phone apps say of the room for files what the page does", () => {
  it.each(TEXTS)("%s", (id, values) => {
    const page = (lang: Lang): string => inLang(lang, () => L(id, values));
    const key = page("pt");
    const ofIphone = (tag: string): unknown =>
      under(
        iphone,
        "strings",
        key,
        "localizations",
        tag,
        "stringUnit",
        "value"
      );
    expect([ofIphone("pt-BR"), ofIphone("en")]).toStrictEqual([
      key,
      page("en"),
    ]);
    // In Portuguese it is the key itself.
    expect(under(android, "en", key, "other")).toBe(page("en"));
    says(key);
  });

  it.each(COUNTED)("%s", (id, values) => {
    const page = (lang: Lang, count: number): string =>
      inLang(lang, () => L(id, { ...values, count })).replace(
        String(count),
        NUMBER
      );
    const key = page("pt", 2);
    for (const [form, count] of [
      ["one", 1],
      ["other", 2],
    ] as const) {
      const ofIphone = (tag: string): unknown =>
        under(
          iphone,
          "strings",
          key,
          "localizations",
          tag,
          "variations",
          "plural",
          form,
          "stringUnit",
          "value"
        );
      const words = [page("pt", count), page("en", count)];
      expect([ofIphone("pt-BR"), ofIphone("en")]).toStrictEqual(words);
      expect([
        under(android, "ptPlurals", key, form),
        under(android, "en", key, form),
      ]).toStrictEqual(words);
    }
    says(key);
  });

  it("with sizes written the same way", () => {
    for (const { bytes, en, pt } of SIZES) {
      expect([
        inLang("en", () => roomSize(bytes)),
        inLang("pt", () => roomSize(bytes)),
      ]).toStrictEqual([en, pt]);
    }
  });
});

// The iPhone's screens have no tests, so they are read: what decides is in those of its core (FileRoomTests.swift).
describe("on the iPhone", () => {
  const [screen = "", store = ""] = written.iPhone;
  const part = (from: string, to = "\n}\n"): string =>
    (screen.split(from)[1] ?? "").split(to)[0] ?? "";

  it("everybody's is in Uso for who may see it, whatever comes of the month", () => {
    const usage = read("ios/Tucano/MemoryUsage.swift");
    expect(usage).toMatch(
      /\n {16}\}\n[^\n]*\n {16}FileRoomCard\(\)\n {16}if let report \{ parts\(report\) \}\n/u
    );
    const card = part("struct FileRoomCard: View {");
    expect(card).toContain("if room.all.there {");
    expect(card).toContain(".onAppear { room.all.show() }");
    expect(card).toContain(".onDisappear { room.all.hide() }");
  });

  it("some goes only from the question, with what was read in it, and only who may is asked", () => {
    expect(screen.match(/store\.freeRoom\(/gu)).toHaveLength(1);
    const card = part("struct FileRoomCard: View {");
    expect(card).toContain(
      "let standing = asked.flatMap { room.stands($0) ? $0 : nil }"
    );
    expect(card).toMatch(
      /presenting: standing\) \{ asked in\n\s+Button\("Apagar arquivos", role: \.destructive\) \{ Task \{ await store\.freeRoom\(asked\) \} \}\n\s+Button\("Cancelar", role: \.cancel\) \{\}\n\s+\} message: \{ Text\(whatGoes\(\$0\)\) \}/u
    );
    expect(card).toContain("{ asked = store.fileRoom.asks(report, $0) }");
    const whose = part("private struct WhoseFiles: View {");
    expect(whose).toContain(
      "free: room.frees && person.part != nil ? { ask(person) } : nil"
    );
    expect(whose).toContain(
      "free: room.frees && report.teamPart != nil ? { ask(nil) } : nil"
    );
    expect(part("private struct WhoseRow: View {")).toContain(
      ".disabled(busy)"
    );
  });

  it("the question says how many go, how much, whose, and until when, each in its place", () => {
    expect(part("struct FileRoomCard: View {")).toContain(
      String.raw`"Liberar \(size($0.part.bytes))?"`
    );
    const question = part("private func whatGoes(");
    expect(question).toContain(
      "let (files, bytes) = (asked.part.files, size(asked.part.bytes))"
    );
    for (const words of [
      String.raw`"Serão apagados \(files) arquivos de \(person.name), \(bytes) no total, em conversas que você não lê."`,
      String.raw`"Serão apagados \(files) arquivos, \(bytes) no total: os que agentes`,
      String.raw`o que foi enviado depois de \(moment(asked.until))."`,
    ]) {
      expect(question).toContain(words);
    }
  });

  it("with the answer lost, it says when the files are still there", () => {
    expect(store).toMatch(
      /switch await fileRoom\.free\(asked\) \{[\s\S]{0,400}\n\s+case \.kept: problem = String\(localized: "Os arquivos não foram apagados\. Tente de novo\."\)\n\s+case \.failed\(let error\): problem = whyNot\(error\)\n/u
    );
  });

  it("each person's own is among the people, and asks once for many changes, and only with its tab in front", () => {
    expect(read("ios/Tucano/People.swift")).toContain(
      "MyFileRoomCard().id(me.id)"
    );
    const own = part("struct MyFileRoomCard: View {");
    expect(own).toContain("if mine.there {");
    expect(own).toMatch(
      /\.task\(id: tabShown \? store\.revision : nil\) \{[\s\S]*guard tabShown else \{ return \}\n[^\n]*\.milliseconds\(500\)\) \} catch \{ return \}\n\s+if told == store\.revision \{ return \}\n\s+told = store\.revision\n\s+mine\.doubt\(\)/u
    );
  });

  it("that it is nearly full is in both places of Pra você, and goes only once the server took it", () => {
    const today = read("ios/Tucano/Today.swift");
    expect(today).toContain(
      "case .room(let near): shell { RoomNearCard(near: near, among: among) }"
    );
    expect(today).toContain(
      "if let near = store.nearRoom { RoomNearCard(near: near, among: overRoom).card() }"
    );
    expect(store).toContain(
      'var nearRoom: NearRoom? { isAdmin && serves("dismissAttachmentRoom") ? inbox?.fileRoom : nil }'
    );
    expect(store).toMatch(
      /func dismiss\(_ near: NearRoom\)[\s\S]*?request\("dismissAttachmentRoom", \["since": \.number\(near\.since\)\]\) \}\) else \{ return false \}[\s\S]*?throw error\n\s+\}\n\s+inboxBook\.dismissed\(near\)\n\s+showInbox\(\)/u
    );
  });

  it("the sign-out, the line and the people are told to it", () => {
    expect(
      store.match(/^ +aiLimits\.left\(\)\n +fileRoom\.left\(\)$/gmu)
    ).toHaveLength(1);
    expect(
      store.match(/^ +aiLimits\.doubt\(\)\n +fileRoom\.doubt\(\)$/gmu)
    ).toHaveLength(2);
  });
});
