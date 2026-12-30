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

const PAIRS = new Map([
  ["(", ")"],
  ["{", "}"],
]);

/** Where what opens at `start`, a parenthesis or a brace, is over. */
const closed = (source: string, start: number): number => {
  const open = source[start] ?? "";
  const close = PAIRS.get(open);
  let depth = 0;
  for (let at = start; at < source.length; at += 1) {
    if (source[at] === open) {
      depth += 1;
    } else if (source[at] === close) {
      depth -= 1;
      if (depth === 0) {
        return at + 1;
      }
    }
  }
  return source.length;
};

/** A view as it is written, from its name to the last of its own modifiers. */
const whole = (source: string, start: number): string => {
  let end = closed(source, source.indexOf("(", start));
  for (;;) {
    const [next] = /^\s*(?:\.\w+(?=[({])|\.\w+| (?=\{))/u.exec(
      source.slice(end, end + 200)
    ) ?? [""];
    if (next === "") {
      return source.slice(start, end);
    }
    end += next.length;
    if (PAIRS.has(source[end] ?? "")) {
      end = closed(source, end);
    }
  }
};

/** What a view is directly in: "HStack(spacing: 8)". An `if` or a `ForEach` around it changes nothing. */
const container = (source: string, start: number): string => {
  let depth = 0;
  for (let at = start; at > 0; at -= 1) {
    if (source[at] === "}") {
      depth += 1;
    } else if (source[at] === "{" && depth > 0) {
      depth -= 1;
    } else if (source[at] === "{") {
      const line = source.slice(source.lastIndexOf("\n", at) + 1, at);
      if (!/\bif\b|\belse\b|\bForEach\b/u.test(line)) {
        return line.trim().replace(/^return /u, "");
      }
    }
  }
  return "";
};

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

  it("text that grows isn't in a frame that doesn't", () => {
    // `minWidth` and `minHeight` are the way: the frame is as large as before, and grows with the text.
    // This sees the frame of the text itself. One around a whole group may scroll, or have room to spare.
    const held = screens.flatMap(({ file, source }) =>
      [...source.matchAll(/\b(?:Label|Text|TextField)\(/gu)]
        .map(({ index }) => whole(source, index))
        .filter(
          (view) =>
            /\.frame\([^)]*\b(?:width|height|maxHeight): (?!\.infinity|nil)/u.test(
              view
            ) && !view.includes(".fixedSymbol(")
        )
        .map((view) => `${file}: ${view}`)
    );

    expect(held).toStrictEqual([]);
  });

  it("a symbol that grows isn't in a frame that doesn't", () => {
    const held = screens.flatMap(({ file, source }) =>
      [...source.matchAll(/\bImage\(systemName:/gu)]
        .map(({ index }) => whole(source, index))
        .filter(
          (view) =>
            /\.frame\([^)]*\b(?:width|height): /u.test(view) &&
            !/\.fixedSymbol\(/u.test(view)
        )
        .map((view) => `${file}: ${view.replace(/\)\..*/u, ")")}`)
    );

    // Each has room for the largest it gets, seen on a phone.
    expect(held).toStrictEqual([
      // In place of a picture.
      `Artifacts.swift: Image(systemName: "photo")`,
      // Taken off the favorites.
      `Chat.swift: Image(systemName: "xmark")`,
      // Clears a search, in a field whose text stops growing.
      `Screens.swift: Image(systemName: "xmark.circle.fill")`,
      `WikiScreens.swift: Image(systemName: "xmark.circle.fill")`,
    ]);
  });

  it("an address is drawn with its places to break, and VoiceOver reads it without them", () => {
    const drawn = screens.flatMap(({ file, source }) =>
      source
        .split("\n")
        .filter((line) => line.includes("AddressBreaks."))
        .map((line) => `${file}: ${line.trim()}`)
    );

    // The only one, in a view of its own that can't be selected to copy.
    expect(drawn).toStrictEqual([
      "Invites.swift: var body: some View { Text(verbatim: AddressBreaks.drawn(text)).accessibilityLabel(Text(verbatim: text)) }",
    ]);
    expect(
      screens.filter(({ source }) =>
        /AddressText\(.*\.textSelection\(/u.test(source)
      )
    ).toStrictEqual([]);
  });

  it("the whole title is the first thing in each form about something with a name", () => {
    const forms = screens.flatMap(({ file, source }) =>
      source.includes(".formTitle(") && file !== "Forms.swift"
        ? [`${file}: ${source.match(/\bWholeTitle\(\)/gu)?.length ?? 0}`]
        : []
    );

    expect(forms).toStrictEqual([
      "AgentEditor.swift: 1",
      "AgentTransfer.swift: 1",
      "AiAccountScreens.swift: 1",
      "RoutineSources.swift: 1",
      // What it asks for, and the wait for the sign-in.
      "ServiceSheet.swift: 2",
      "WikiMore.swift: 1",
      "WikiReview.swift: 1",
    ]);

    // VoiceOver already reads it whole at the top, and with the normal size of text the form is as it was.
    const source = read("Forms.swift");
    const title = source.slice(source.indexOf("struct TitleInFull"));
    expect(title.slice(0, title.indexOf("\n}\n"))).toContain(
      ".accessibilityHidden(true)"
    );
    expect(source).toContain("large && cut ? title : nil");
  });

  it("a long title above an independently scrolling view leaves room for its body", () => {
    const forms = read("Forms.swift");
    expect(forms).toContain("ViewThatFits(in: .vertical)");
    expect(forms).toContain(".frame(maxHeight: height / 3)");
  });

  it("every invite sheet shows its full title when large text no longer fits in the bar", () => {
    expect(
      read("Invites.swift").match(
        /\.sheetTitle\(String\(localized: "Convidar alguém"\)\)/gu
      )
    ).toHaveLength(3);
    const forms = read("Forms.swift");
    expect(forms).toMatch(
      /\.safeAreaInset\(edge: \.top, spacing: 0\) \{\s+if large && cut && !scrolls \{\s+ViewThatFits\(in: \.vertical\) \{\s+fullTitle/u
    );
    expect(forms).toContain("SheetTitle(title: title, scrolls: false)");
  });

  it("a part that stops at a height scrolls there", () => {
    const stopped = screens.flatMap(({ file, source }) =>
      [
        ...source.matchAll(/\bmaxHeight: (?!\.infinity|nil)(?<most>.*)\)/gu),
      ].map(({ groups }) => `${file}: ${groups?.most}`)
    );

    expect(stopped).toStrictEqual([
      // A picture.
      "Artifacts.swift: 280, alignment: .leading",
      "Forms.swift: height / 3",
      // The messages not sent yet. With larger text it leaves room for what can be done with one.
      "Offline.swift: max(items.count == 1 ? 80 : 150, size.isAccessibilitySize ? one + line : one)",
      // A proposal over the field of its conversation.
      "Proposals.swift: 340",
    ]);
  });

  it("text goes to another line, or scrolls, before it leaves the screen", () => {
    // `.fixedSize(horizontal: false, vertical: true)` is the way for a text, and `WideAsText` for a field.
    expect(
      viewsWith(/\.fixedSize\((?:\)|[^)]*horizontal: true)/gu)
    ).toStrictEqual([
      // Two words in a pill, with a line of its own when the text is large: the next test.
      `AgentTest.swift: Text("Em teste")`,
    ]);
  });

  it("the pill of an agent in test has a line of its own as soon as the text is large", () => {
    const beside = screens.flatMap(({ file, source }) =>
      [...source.matchAll(/\bTestBadge\(/gu)]
        .map(({ index }) => container(source, index))
        .filter(
          (around) =>
            !around.startsWith("VStack(") &&
            !/^SideOrStack\(.*from: .*\.xLarge/u.test(around)
        )
        .map((around) => `${file}: ${around}`)
    );

    expect(beside).toStrictEqual([]);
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
      // The title at the top of a form, between its two buttons. When it is cut, the form begins with all of it.
      "Forms.swift: Text(verbatim: title)",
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
