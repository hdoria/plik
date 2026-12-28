// In the iPhone app the text follows the size chosen in the phone's Settings. A size written on a screen doesn't, so
// every size is in TextStyles.swift, and what stops growing is in the lists below, each with its reason. Something new
// in one of them is a decision: a longer list means more text that a person with low vision can't enlarge.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const APP = path.join(import.meta.dirname, "../mobile/ios/Tucano");
const STYLES = "TextStyles.swift";

const read = (file: string): string =>
  readFileSync(path.join(APP, file), "utf-8");

/** Every screen, without the comments: they may name what the code may not use. */
const screens = readdirSync(APP)
  .toSorted()
  .filter((file) => file.endsWith(".swift") && file !== STYLES)
  .map((file) => ({
    file,
    source: read(file).replaceAll(/(?<!:)\/\/.*$/gmu, ""),
  }));

/** "Screens.swift: Text(name)": each view that has the modifier, by what comes before it. */
const viewsWith = (modifier: RegExp): string[] =>
  screens.flatMap(({ file, source }) =>
    [...source.matchAll(modifier)].map(({ index }) => {
      const before = source.slice(0, index);
      const views = [
        ...before.matchAll(/\b(?:Button|Image|Label|Text|TextField)\(/gu),
      ];
      const view = before.slice(views.at(-1)?.index ?? 0);
      // Its own modifiers up to there say nothing about what it is.
      const [shown = ""] = view.split(/\n|\)\.(?=[a-z])/u);
      return `${file}: ${shown.trim().replace(/\)$/u, "")})`;
    })
  );

describe("text sizes in the iPhone app", () => {
  it("no screen writes a size of its own", () => {
    const written = screens.flatMap(({ file, source }) =>
      [
        ...source.matchAll(
          /\.system\(\s*size:.*|\bUIFont\b.*|\.custom\(.*|\bTextStyle\(.*/gu
        ),
      ].map(([found]) => `${file}: ${found}`)
    );

    expect(written).toStrictEqual([]);
  });

  it("only symbols and what is drawn in a small fixed shape keep their size", () => {
    const kept = viewsWith(/\.(?:fixedSymbol|symbol)\(/gu).filter(
      (view) => !view.includes(": Image(systemName:")
    );

    expect(kept).toStrictEqual([
      // How many faces are left out, in the last face's place. Who they are is on the screen it opens.
      String.raw`Components.swift: Text("+\(agents.count - max)")`,
      // The first letter of a service, in place of its picture: the name is beside it.
      "ConnectorScreens.swift: Text(String(name.prefix(1)))",
      // The initials of a person, in place of their picture: the name is beside them.
      "People.swift: Text(initials)",
      // The face of a channel with nobody in it: the name, with its #, is beside it.
      `Screens.swift: Text("#")`,
      // The initial of who uses the app, as an icon of the tab bar.
      "TabBar.swift: Text(String(initial)",
      // How many of the team are left out, in a square like the faces beside it. The team is on the screen Time.
      String.raw`Today.swift: Text("+\(team.count - 4)")`,
    ]);
  });

  it("the styles for reading grow to the end, and each of the others stops where it was decided", () => {
    const styles = read(STYLES);
    const named = new Map(
      [
        ...styles.matchAll(
          /private static let (?<name>\w+) = DynamicTypeSize\.(?<size>\w+)/gu
        ),
      ].map(({ groups }) => [groups?.name ?? "", groups?.size ?? ""])
    );
    const limits = [
      ...styles.matchAll(
        /static let (?<name>\w+) = TextStyle\(size: \d+, like: \.\w+(?:, limit: \.?(?<limit>\w+))?\)/gu
      ),
    ].map(({ groups }): [string, string] => {
      const limit = groups?.limit ?? "none";
      return [groups?.name ?? "", named.get(limit) ?? limit];
    });

    expect(Object.fromEntries(limits)).toStrictEqual({
      // Names, messages, descriptions and the words of the buttons.
      action: "none",
      body: "none",
      detail: "none",
      label: "none",
      message: "none",
      name: "none",
      note: "none",
      // Titles of a card: past this the text under them is as large.
      card: "accessibility2",
      count: "accessibility2",
      document: "accessibility2",
      figure: "accessibility2",
      group: "accessibility2",
      person: "accessibility2",
      // Titles of a screen: they start large, and a long word has to fit in the width.
      opening: "accessibility1",
      page: "accessibility1",
      screen: "accessibility1",
      step: "accessibility1",
      // One line in a place that is as wide as it is.
      bar: "accessibility1",
      field: "accessibility2",
      segment: "accessibility1",
      // Held over the field of a conversation: it leaves room for the messages.
      pinned: "accessibility2",
      // The bar at the top of a conversation and the tab bar don't get taller.
      barName: "xxLarge",
      barNote: "large",
      tab: "xxLarge",
    });
  });

  it("a style that stops early is used only in the place it is for", () => {
    const early = "bar|barName|barNote|field|pinned|segment|tab";
    const used = screens.flatMap(({ file, source }) =>
      [
        ...source.matchAll(
          new RegExp(String.raw`Style\(\.(?<name>${early})\b`, "gu")
        ),
      ].map(({ groups }) => `${groups?.name}: ${file}`)
    );

    expect(used.toSorted()).toStrictEqual([
      // Voltar.
      "bar: OnboardingPieces.swift",
      // Pular.
      "bar: OnboardingPieces.swift",
      // Its title, between two round buttons.
      "bar: Scanner.swift",
      // Cancelar, beside the search field.
      "bar: Screens.swift",
      // A channel.
      "barName: Chat.swift",
      // An agent.
      "barName: Chat.swift",
      "barNote: Chat.swift",
      "barNote: Chat.swift",
      "field: Chat.swift",
      "field: FirstAgent.swift",
      // Buscar conversas.
      "field: Screens.swift",
      // Peça algo ao time.
      "field: Today.swift",
      // Buscar na wiki.
      "field: WikiScreens.swift",
      "pinned: AgentTest.swift",
      "pinned: Paused.swift",
      // Agentes, Pessoas, Wiki.
      "segment: Screens.swift",
      // The count on an icon.
      "tab: TabBar.swift",
      // The name under it.
      "tab: TabBar.swift",
    ]);
  });

  it("no screen stops the growth by itself", () => {
    const stopped = screens.flatMap(({ file, source }) =>
      [...source.matchAll(/\.dynamicTypeSize\([^)]*\)/gu)].map(
        ([found]) => `${file}: ${found}`
      )
    );

    // The welcome's drawing has a bubble with words in it. VoiceOver skips it, and the text is under it.
    expect(stopped).toStrictEqual(["Home.swift: .dynamicTypeSize(.large)"]);
  });

  it("large text is cut only where it has to be one line", () => {
    // `.lines(2)` is the way: two lines with the normal size, as many as it takes with a larger one.
    // A field that grows as one writes says a range (`.lineLimit(1...6)`), and scrolls inside.
    const cut = viewsWith(/\.lineLimit\((?![^)]*\.\.\.)/gu);

    expect(cut).toStrictEqual([
      // Two words in a pill by the agent's name.
      `AgentTest.swift: Text("Em teste")`,
      // The bar at the top of a conversation: the channel or the agent, and the line under it.
      String.raw`Chat.swift: Text("# \(c.name)")`,
      'Chat.swift: Text(busy.isEmpty ? (c.members.count == 1 ? String(localized: "1 agente") : String(localized: "\\(c.members.count) agentes")) : busy.count == 1 ? "\\(busy[0].name) está trabalhando…" : "\\(busy.count) trabalhando…")',
      "Chat.swift: Text(a.name)",
      "Chat.swift: Text(work.map(Activity.word) ?? a.role)",
      // The range of the answer's field, by its name.
      "Decisions.swift: TextField(placeholder, text: text, axis: .vertical)",
      // A long proposal shows its beginning, says so and opens whole.
      "Proposals.swift: Text(verbatim: text)",
      "TabBar.swift: Text(title)",
    ]);
  });

  it("large text doesn't shrink to fit", () => {
    // `.lines(1, shrink: 0.8)` shrinks with the normal size only.
    expect(viewsWith(/\.minimumScaleFactor\(/gu)).toStrictEqual([
      // Four names share the width of the narrowest iPhone.
      "TabBar.swift: Text(title)",
    ]);
  });
});
