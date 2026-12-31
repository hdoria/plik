// An avatar is only a drawing to a screen reader, because the name is nearly always written beside it, and says the name
// where it is alone (`alone`, components/ui.tsx). The last test reads the app's code for an avatar with nothing beside it
// that doesn't ask for the name: it would be a button, or a face, that says nothing at all.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "@babel/parser";
import { createElement } from "react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  AgentAvatar,
  AVATARS,
  MeAvatar,
  TucaMark,
} from "../src/renderer/src/components/ui";
import { FELT_LOOK } from "../src/shared/felt";

const PICTURE = "data:image/png;base64,AAAA";
const LIA = { color: "sky", name: "Lia" } as const;
const WAYS = {
  "a drawn character": { ...LIA, avatar: AVATARS[0]! },
  "a picture": { ...LIA, picture: PICTURE },
  plush: { ...LIA, ...FELT_LOOK },
  "the plain square": LIA,
};

// The avatar's own tag, and whether anything else of it is said.
const drawn = (avatar: ReactNode) => {
  const html = renderToStaticMarkup(avatar);
  return { all: html, own: html.slice(0, html.indexOf(">") + 1) };
};

describe("an avatar, to a screen reader", () => {
  it.each(Object.entries(WAYS))(
    "is a drawing beside an agent's name, and says it alone: %s",
    (_, agent) => {
      const beside = drawn(createElement(AgentAvatar, { agent }));
      expect(beside.own).toContain('aria-hidden="true"');
      expect(beside.all).not.toContain("Lia");
      const alone = drawn(createElement(AgentAvatar, { agent, alone: true }));
      expect(alone.own).toContain('aria-label="Lia" role="img"');
      expect(alone.own).not.toContain("aria-hidden");
    }
  );

  it("is a drawing beside the Tuca's name, and says it alone", () => {
    const tuca = { color: "amber", kind: "tuca", name: "Tuca" } as const;
    for (const [beside, alone] of [
      [createElement(TucaMark), createElement(TucaMark, { alone: true })],
      [
        createElement(AgentAvatar, { agent: tuca }),
        createElement(AgentAvatar, { agent: tuca, alone: true }),
      ],
    ]) {
      expect(drawn(beside).own).toContain('aria-hidden="true"');
      expect(drawn(beside).own).not.toContain("aria-label");
      expect(drawn(alone).own).toContain('aria-label="Tuca" role="img"');
    }
  });

  it.each([undefined, PICTURE])(
    "never says a person's initials, and says the name alone (picture: %s)",
    (picture) => {
      const me = { initials: "BE", picture };
      expect(drawn(createElement(MeAvatar, me)).own).toContain(
        'aria-hidden="true"'
      );
      const alone = drawn(createElement(MeAvatar, { ...me, alone: "Bia" }));
      expect(alone.own).toContain('aria-label="Bia" role="img"');
      expect(alone.own).not.toContain("aria-hidden");
    }
  );
});

// ---------- every avatar of the app ----------

const AVATAR = new Set([
  "AgentAvatar",
  "Face",
  "MeAvatar",
  "MyAvatar",
  "Owner",
  "PersonAvatar",
  "TucaMark",
  "Who",
  "WhoAvatar",
]);
// A tag is written with its whole name, so a file without any of these words has no avatar to read.
const NAMES_ONE = new RegExp(`\\b(?:${[...AVATAR].join("|")})\\b`, "u");
// What is pressed or picked is said by what is in it, and by nothing outside.
const PRESSED = new Set(["a", "button", "label"]);
// These say nothing, and the name is said all the same: by who shows the avatar they hold, or by a line with everyone's.
// A new one here needs the same reason.
const SAID_ELSEWHERE = new Map([
  ["AgentHero AgentHero", "under the page's heading, the agent's name"],
  ["Board CardPanel", "a line names all who are on the card"],
  ["Logins LeveLogins", "a line names all who use the login"],
  ["MeButton MeButton", "with my name, on the button and over its menu"],
  ["Numbers Day", "in a picture of the day, with its own words"],
  ["PanelCard Face", "a drawing over a notice, of nobody in the app"],
  ["PersonPicture MyAvatar", "with my name, on the org chart's card"],
  ["RequestRows Face", "in an aria-hidden, before the two names"],
  ["Wiki Who", "with who wrote the page, or the version"],
]);

interface Node {
  [key: string]: unknown;
  arguments?: unknown;
  attributes?: unknown;
  children?: unknown;
  end: number;
  loc: { start: { line: number } };
  name?: unknown;
  start: number;
  type: string;
  value?: unknown;
}
const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";
const nodesIn = (value: unknown): Node[] =>
  (Array.isArray(value) ? value : [value]).filter(isNode);
const at = (node: Node, ...keys: string[]): Node | undefined => {
  let found: unknown = node;
  for (const key of keys) {
    found = isNode(found) ? found[key] : undefined;
  }
  return isNode(found) ? found : undefined;
};
const nameOf = (node: Node | undefined): string =>
  typeof node?.name === "string" ? node.name : "";
const tagOf = (node: Node): string =>
  nameOf(at(node, "openingElement", "name"));
const has = (node: Node, ...names: string[]): boolean =>
  nodesIn(at(node, "openingElement")?.attributes).some((attribute) =>
    names.includes(nameOf(at(attribute, "name")))
  );

const isMap = (node: Node): boolean =>
  node.type === "CallExpression" &&
  nameOf(at(node, "callee", "property")) === "map";
const holds =
  (inside: Node) =>
  (node: Node): boolean =>
    node.start <= inside.start && inside.end <= node.end;

const DECLARES = new Set(["FunctionDeclaration", "VariableDeclarator"]);
const nothing = (): boolean => false;
type Says = (node: Node | undefined) => boolean;
// By what kind of code it is. Any other is taken for words.
const SAYS: Record<string, (node: Node, says: Says) => boolean> = {
  ArrowFunctionExpression: (node, says) =>
    at(node, "body")?.type === "BlockStatement" || says(at(node, "body")),
  BooleanLiteral: nothing,
  CallExpression: (node, says) =>
    !isMap(node) || nodesIn(node.arguments).some(says),
  ConditionalExpression: (node, says) =>
    says(at(node, "consequent")) || says(at(node, "alternate")),
  JSXElement: (node, says) => {
    const tag = tagOf(node);
    if (has(node, "aria-hidden")) {
      return false;
    }
    if (tag === "Icon" || AVATAR.has(tag)) {
      return has(node, "alone");
    }
    return (
      has(node, "aria-label") ||
      /^[A-Z]/u.test(tag) ||
      nodesIn(node.children).some(says)
    );
  },
  JSXEmptyExpression: nothing,
  JSXExpressionContainer: (node, says) => says(at(node, "expression")),
  JSXFragment: (node, says) => nodesIn(node.children).some(says),
  JSXText: (node) => typeof node.value === "string" && node.value.trim() !== "",
  LogicalExpression: (node, says) => says(at(node, "right")),
  NullLiteral: nothing,
};
// Whether what this part of the screen shows has any words to say.
const says: Says = (node) =>
  node !== undefined && (SAYS[node.type]?.(node, says) ?? true);

// Whether an avatar that asks for no name has some words with it, from what holds it (the nearest last) out to what is
// pressed, to its place in a list, or to the whole component. Not whether those words are the name.
const hasWordsBeside = (avatar: Node, holders: Node[]): boolean => {
  // One of a list: what is outside is of them all, such as "+3".
  let oneOfMany = false;
  for (const holder of holders.toReversed()) {
    oneOfMany ||= isMap(holder);
    if (holder.type === "JSXElement" || holder.type === "JSXFragment") {
      const tag = tagOf(holder);
      const inside = nodesIn(holder.children);
      const others = inside.filter((child) => !holds(avatar)(child));
      // It is in the label, which is what is pressed.
      if (tag === "Popover" && others.length === inside.length) {
        return false;
      }
      if (
        has(holder, "aria-hidden") ||
        (!oneOfMany &&
          (has(holder, "aria-label", "label") || others.some(says)))
      ) {
        return true;
      }
      if (PRESSED.has(tag)) {
        return false;
      }
    }
  }
  return false;
};
// Where one of those is, and in which component.
const silentIn = (code: string): { by: string; line: number }[] => {
  const silent: { by: string; line: number }[] = [];
  // What holds the node that is being read, the nearest last.
  const holders: Node[] = [];
  const visit = (node: Node, within: string): void => {
    const declared = DECLARES.has(node.type) ? nameOf(at(node, "id")) : "";
    const by = /^[A-Z]/u.test(declared) ? declared : within;
    if (
      node.type === "JSXElement" &&
      AVATAR.has(tagOf(node)) &&
      !has(node, "alone") &&
      !hasWordsBeside(node, holders)
    ) {
      silent.push({ by, line: node.loc.start.line });
    }
    holders.push(node);
    for (const value of Object.values(node)) {
      for (const child of nodesIn(value)) {
        visit(child, by);
      }
    }
    holders.pop();
  };
  const { program } = parse(code, {
    plugins: ["typescript", "jsx"],
    sourceType: "module",
  });
  for (const node of nodesIn(program)) {
    visit(node, "");
  }
  return silent;
};

const silent = (inside: string): boolean =>
  silentIn(`const X = () => <p>Team{${inside}}</p>`).length > 0;
const AVATAR_OF_A = "<AgentAvatar agent={a} />";

describe("an avatar with nothing beside it", () => {
  it.each([
    `<button>${AVATAR_OF_A}</button>`,
    '<button><Icon name="x" /><MeAvatar initials="B" /></button>',
    `list.map((a) => <span>${AVATAR_OF_A}</span>)`,
    `<b>{list.map((a) => ${AVATAR_OF_A})}+{list.length - 4}</b>`,
    `<Popover label={${AVATAR_OF_A}} title="Look">Pick one</Popover>`,
  ])("is found by this test: %s", (code) => {
    expect(silent(code)).toBeTruthy();
  });

  it.each([
    "<button><AgentAvatar agent={a} alone /></button>",
    `<button>${AVATAR_OF_A}{a.name}</button>`,
    `list.map((a) => <span>${AVATAR_OF_A}{a.name}</span>)`,
    `<Popover label={<>${AVATAR_OF_A}{a.name}</>}>Pick one</Popover>`,
    "<button aria-label={a.name}><span><Who by={a} /></span></button>",
    "<button><span aria-hidden><Who by={a} /></span></button>",
  ])("isn't what this test takes for one: %s", (code) => {
    expect(silent(code)).toBeFalsy();
  });

  // It reads more with each new screen, so it may take the time that every test has on Windows.
  it("asks for the name, everywhere in the app", () => {
    const root = path.resolve("src/renderer/src");
    const files = readdirSync(root, { encoding: "utf-8", recursive: true });
    const found = files
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => ({
        code: readFileSync(path.join(root, file), "utf-8"),
        file,
      }))
      .filter(({ code }) => NAMES_ONE.test(code))
      .flatMap(({ code, file }) =>
        silentIn(code).map(({ by, line }) => ({
          by: `${path.basename(file, ".tsx")} ${by}`,
          where: `${file}:${line} ${by}`,
        }))
      );
    expect(
      found.filter(({ by }) => !SAID_ELSEWHERE.has(by)).map((f) => f.where)
    ).toStrictEqual([]);
    // One that is gone from the app goes from the list too.
    expect(new Set(found.map(({ by }) => by))).toStrictEqual(
      new Set(SAID_ELSEWHERE.keys())
    );
  }, 60_000);
});
