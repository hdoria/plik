// Which people a message calls with @name: where each name is read, and what
// reading a long message costs. The rest of the rule is in people-roles.test.ts,
// team-rules.test.ts and team-round4.test.ts.
import { describe, expect, it, vi } from "vitest";

import {
  mentionedPeople,
  mentionsChannel,
  toPeopleOnly,
} from "../src/core/person-mentions";
import type { Person } from "../src/shared/types";

const person = (id: string, name: string): Person => ({
  about: "",
  id,
  name,
  role: "member",
});
const everyone = [
  person("ana", "Ana"),
  person("teste", "Ana Teste"),
  person("joao", "João Lima"),
];
const called = (text: string): string[] =>
  mentionedPeople(text, everyone, []).map(({ id }) => id);

describe("the people a message calls", () => {
  it.each(["All", "Everyone"])(
    "recognizes a full name starting with %s",
    (first) => {
      const short = person("one", `${first} Lima`);
      const long = person("two", `${first} Lima Santos`);
      const people = [short, long];
      const text = `@${first.toUpperCase()}  Líma Santos, please`;
      expect(mentionedPeople(text, people, [])).toStrictEqual([long]);
      expect(toPeopleOnly(text, people, [])).toBeTruthy();
      expect(mentionsChannel(text, people)).toBeFalsy();
      expect(mentionsChannel(`${text} @all`, people)).toBeTruthy();
      expect(mentionedPeople(`@${first} Limas`, people, [])).toStrictEqual([]);
      expect(toPeopleOnly(`@${first} Limas`, people, [])).toBeFalsy();
      expect(mentionsChannel(`@${first} Limas`, people)).toBeTruthy();
      expect(mentionedPeople(`\`${text}\``, people, [])).toStrictEqual([]);
    }
  );

  it("lets only callable agents claim a handle before a full name", () => {
    const all = person("a", "All Lima");
    const souza = person("b", "Everyone Souza");
    const people = [all, souza, person("c", "Lia Silva")];
    const agents = [
      { handle: "ALL" },
      { handle: "everyone" },
      { handle: "lia" },
    ];
    const text = "@All Lima and @Everyone Souza";
    expect(mentionedPeople(text, people, agents)).toStrictEqual([all, souza]);
    expect(toPeopleOnly(text, people, agents)).toBeTruthy();
    expect(mentionedPeople("@all @everyone", people, agents)).toStrictEqual([]);
    expect(mentionedPeople("@Lia Silva", people, agents)).toStrictEqual([]);
    expect(toPeopleOnly(`${text} @lia`, people, agents)).toBeFalsy();
  });

  it("keeps channel handles out of individual name lookups", () => {
    const people = [person("a", "All Lima"), person("b", "Everyone")];
    expect(mentionedPeople("@ALL @everyone", people, [])).toStrictEqual([]);
    expect(toPeopleOnly("@all @EVERYONE", people, [])).toBeFalsy();
    expect(mentionedPeople("@everyone @alllima", people, [])).toStrictEqual([
      people[0],
    ]);
  });

  it("distinguishes full handles that share their first 32 characters", () => {
    const prefix = "a".repeat(29);
    const one = person("one", `All ${prefix}lima`);
    const two = person("two", `All ${prefix}silva`);
    const text = `@all${prefix}silva`;
    expect(mentionsChannel(text)).toBeFalsy();
    expect(mentionedPeople(text, [one, two], [])).toStrictEqual([two]);
    expect(toPeopleOnly(text, [one, two], [])).toBeTruthy();
  });

  it("recognizes a whole channel mention outside code, regardless of case", () => {
    for (const text of [
      "@all",
      "Hi @EVERYONE!",
      "Oi,@all",
      "Aviso:@all",
      "👋@everyone",
      "—@all",
      "@bia,@all",
      "(@All)",
      "`@all`\n@Everyone, news",
    ]) {
      expect(mentionsChannel(text)).toBeTruthy();
    }
    for (const text of [
      "all everyone",
      "ana@all.com @@everyone",
      "é@all @allá @all-hands @everyone_else @allison",
      "https://example.org/@all @everyone.example @all/team",
      "`@all` and ```\n@everyone\n```",
      "~~~\n@all",
    ]) {
      expect(mentionsChannel(text)).toBeFalsy();
    }
  });

  it("reads each name in its own place, whatever accents, spaces, code and other @ come before it", () => {
    expect(
      called(
        "ação  é a@example.com @@ `@Ana` @ @João  Lima, e @Ana\t Te\u0301ste"
      )
    ).toStrictEqual(["joao", "teste"]);
    expect(called("@João @ab  é @ana testes")).toStrictEqual(["ana"]);
  });

  // It is read while the message is being sent. Counted, not timed.
  it("reads a message once, however many @ it has", () => {
    const text = `${"@ab ".repeat(20_000)}@Ana Teste`;
    const folds = vi.spyOn(String.prototype, "normalize");
    const found = called(text);
    let read = 0;
    for (const folded of folds.mock.contexts) {
      read += String(folded).length;
    }
    folds.mockRestore();
    expect(found).toStrictEqual(["teste"]);
    expect(read).toBeLessThan(2 * text.length);
  });
});
