import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

const APP = path.join(import.meta.dirname, "../mobile/ios/Tucano");
const read = (file: string): string =>
  readFileSync(path.join(APP, file), "utf-8");

test("the iPhone's reconnect notice reserves the same space above the conversation through reconnects", () => {
  const notice = read("LineNotice.swift");
  expect(notice).toContain("Sem conexão: tentando de novo");
  expect(notice).toContain(".allowsHitTesting(false)");
  expect(notice).toContain("overlay(alignment: .bottom) { LineNotice() }");
  expect(notice).toContain(
    "safeAreaInset(edge: .top, spacing: 0) { LineNotice(reservesSpace: true) }"
  );
  expect(notice).toMatch(
    /if reservesSpace \{\s+offline\.hidden\(\)\s+connecting\.hidden\(\)/u
  );
  expect(read("Root.swift")).not.toContain("Sem conexão: tentando de novo");
});

test("the iPhone keeps the reconnect notice away from the title and fixed controls", () => {
  const root = read("Root.swift");
  for (const screen of [
    "ChatsScreen()",
    "TeamScreen()",
    "MoreScreen(switchServer: switchServer)",
  ]) {
    expect(root).toContain(`${screen}.lineNotice(at: .bottom)`);
  }
  expect(root).toContain(".lineNotice(at: route.hasOwnBottom ? nil : .bottom)");
  expect(read("Today.swift")).toMatch(
    /\.lineNotice\(at: \.bottom\)\s+\.safeAreaInset\(edge: \.bottom, spacing: 0\) \{ if asks \{ askBar \} \}/u
  );
  expect(read("WikiReview.swift")).toMatch(
    /\.lineNotice\(at: \.bottom\)\s+\.safeAreaInset\(edge: \.bottom\) \{\s+if let c = WikiChange\.stillWaiting\(change\)/u
  );
  // What takes the change's place on its screen says it too.
  expect(read("WikiReview.swift")).toMatch(
    /if waiting, let out \{[^{}]+\.lineNotice\(at: \.bottom\)\s+\} else if over \{ WikiChangesScreen\(decided: true\)\.lineNotice\(at: \.bottom\) \} else \{ one \}/u
  );
  expect(read("Chat.swift")).toContain(".lineNotice(at: .top)");
});

test("the iPhone keeps the reconnect notice when a wiki change is unavailable", () => {
  expect(read("Root.swift")).toMatch(
    /if let area = route\.area, !store\.has\(area\) \{\s+NotServed\(\)\.lineNotice\(at: \.bottom\)/u
  );
});
