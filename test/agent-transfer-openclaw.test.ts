// The package of an OpenClaw Template, read without a database
// (docs/agent-transfer.md, "From OpenClaw"): what of it becomes an agent and its
// skills, what is said to stay, and what is refused of one made to do harm.
import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { identityOf } from "../src/core/postgres/agent-identity";
import { readAgentFile } from "../src/core/postgres/agent-transfer-format";
import {
  isOpenClaw,
  readOpenClaw,
} from "../src/core/postgres/agent-transfer-openclaw";
import { AGENT_FILE, AGENT_FILE_SENT } from "../src/shared/agent-transfer";
import { AGENT_LIMITS } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import {
  FULL,
  HEAD,
  longName,
  packageOf,
  SECRETS,
  sent,
  tarOf,
  templateOf,
} from "./helpers/openclaw-package";
import type { Entry } from "./helpers/openclaw-package";

const refused = (text: string): string => {
  try {
    readOpenClaw(text);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "read";
};
const said = (key: string, values?: Record<string, number | string>): string =>
  L(`core.agentTransfer.openclaw.${key}`, { ...values });
const BIG = L("shared.agentTransfer.packageTooBig");
const withAgents = (source: string): string =>
  `${HEAD}workspace:\n  bootstrapFiles:\n    AGENTS.md: { source: "${source}" }\n`;
const withSkill = (path: string): string =>
  `${HEAD}skills:\n  - path: "${path}"\n`;
const skill = (
  name: string,
  body = "Do it.",
  description = "When asked."
): string => `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;
const outOf = (text: string): Record<string, string[]> =>
  Object.fromEntries(
    (readOpenClaw(text).out ?? []).map(({ names, what }) => [what, names])
  );

// Accents piled on the letter before them.
const marks = (n: number): string => "\u0301\u0316".repeat(n);
const long = (n: number): string => `categories: [${"a".repeat(n)}]\n`;
const nameOf = (line: string): string | undefined =>
  readOpenClaw(
    templateOf({ head: `schemaVersion: 1\nagent:\n  id: triage\n${line}` })
  ).agents[0]?.name;
const manifest = (over: Partial<Entry> = {}): Entry => ({
  data: `---\n${HEAD}---\nSoul.`,
  name: "package/CLAW.md",
  ...over,
});
const given = (n: number, body?: string): string =>
  templateOf({
    files: Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `s/${i}/SKILL.md`,
        skill(`s${i}`, body),
      ])
    ),
    head: `${HEAD}skills:\n${Array.from({ length: n }, (_, i) => `  - path: s/${i}\n`).join("")}`,
  });

// The processor's time, and not the clock's: a busy machine is no work of this.
const taken = (work: () => void): number => {
  const start = process.threadCpuUsage();
  work();
  const { system, user } = process.threadCpuUsage(start);
  return (system + user) / 1000;
};

describe("an OpenClaw Template", () => {
  it("becomes one agent, with its skills, and says all that stays", () => {
    const { agents, out, skills, ...read } = readOpenClaw(templateOf(FULL));
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({
      effort: "low",
      handle: "incident-triage",
      instructions:
        "# AGENTS.md\n\n# Operating program\n\nFollow SOUL.md.\n\n# SOUL.md\n\n# Triage\n\nReview each incident.",
      name: "Incident triage",
      role: "Reviews incidents and says who takes each one.",
    });
    expect(skills).toStrictEqual([
      {
        agents: ["incident-triage"],
        body: "1. Say who is on call.\n2. Run {baseDir}/scripts/page.sh",
        description: "Use when an incident opens.",
        name: "checklist",
      },
      {
        agents: ["incident-triage"],
        body: "Write what is open.",
        description: "Use when the shift ends.",
        name: "handoff",
      },
    ]);
    expect(read).toStrictEqual({
      channels: [],
      from: "openclaw",
      left: [],
      routines: [],
      stays: [],
    });
    expect(out).toStrictEqual([
      { names: ["statuspage", "tracker"], what: "connections" },
      { names: ["audit", "#2"], what: "plugins" },
      {
        names: ["HEARTBEAT.md", "heartbeat", "Daily incident summary", "#2"],
        what: "routines",
      },
      { names: ["@acme/triage"], what: "skills" },
      { names: ["checklist"], what: "skill-parts" },
      { names: ["LICENSE", "workspace/policy.md"], what: "files" },
      { names: ["BOOTSTRAP.md"], what: "first-run" },
      {
        names: [
          "model",
          "tools",
          "identity.emoji",
          "identity.theme",
          "categories",
        ],
        what: "settings",
      },
      { names: ["agent.channelAccount"], what: "unknown" },
    ]);
  });

  it("tells no secret of what stays, in what it reads or in what it refuses", () => {
    const whole = JSON.stringify(readOpenClaw(templateOf(FULL)));
    const refusals = [
      FULL.head.replace("categories: [operations]", "mcpServers: {}"),
      FULL.head.replace("schemaVersion: 1", "schemaVersion: 2"),
      `${FULL.head}broken: [sk-ant-api03-Zx81kQ0pLm27vB`,
      FULL.head.replace("id: incident-triage", "id: C0SALES99"),
      FULL.head.replace("source: workspace/policy.md", "source: ../C0SALES99"),
    ].map((head) => refused(templateOf({ ...FULL, head })));
    expect(refusals).not.toContain("read");
    for (const secret of SECRETS) {
      expect([whole, ...refusals].join("\n")).not.toContain(secret);
    }
  });

  it("says only which one it was of a name that is a password or an address", () => {
    const names = [
      "Linear",
      "node.js v1.2",
      "https://ana:hunter22x@mcp.example.com/sse",
      "https://hooks.example.com/services/T00/B00/XyZ9",
      "mcp.example.com/sse?token=aB3xK9",
      "wss://bot.example.com",
      "sk-ant-api03-Zx81kQ0pLm27vB",
      "API_KEY=aB3xK9mQ",
      "n8n.example.com/webhook/8f3c2d1e",
      "desk:hunter22x@localhost",
      "120363041234567890@g.us",
      "+55 11 99999-1234",
      "eyJhbGciOi.J9x.q1",
      // What gives it away is past what would show.
      `${"desk ".repeat(13)}sk-ant-api03-Zx81kQ0pLm27vB`,
    ];
    const head = `${HEAD}mcpServers:\n${names.map((name) => `  ${JSON.stringify(name)}: {}\n`).join("")}`;
    expect(outOf(templateOf({ head })).connections).toStrictEqual([
      "Linear",
      "node.js v1.2",
      ...names.slice(2).map((_, i) => `#${i + 3}`),
    ]);
    // A date is none of those.
    const files = { "notes/2026-12-31.md": "x", "to/ana@example.com.md": "x" };
    expect(outOf(templateOf({ files })).files).toStrictEqual([
      "notes/2026-12-31.md",
      "#2",
    ]);
  });

  it("shows of a skill or a plugin only a name in ClawHub", () => {
    const refs = ["@acme/triage", "git@host.example:team/private.git", "a/b/c"];
    const list = refs.map((ref) => `  - { ref: "${ref}", version: 1 }\n`);
    const head = `${HEAD}skills:\n${list.join("")}plugins:\n${list.join("")}`;
    const names = ["@acme/triage", "#2", "#3"];
    expect(outOf(templateOf({ head }))).toStrictEqual({
      plugins: names,
      skills: names,
    });
  });

  it("puts no name over the instructions when they have one part", () => {
    expect(readOpenClaw(templateOf()).agents[0]?.instructions).toBe(
      "# Triage\n\nReview each incident."
    );
    const alone = templateOf({
      files: { "workspace/AGENTS.md": "Only this." },
      head: withAgents("workspace/AGENTS.md"),
      soul: "\n \n",
    });
    expect(readOpenClaw(alone).agents[0]?.instructions).toBe("Only this.");
  });

  it("without a name takes the one of its look, and then its id", () => {
    expect(nameOf("  identity: { name: Ada }")).toBe("Ada");
    expect(nameOf("")).toBe("triage");
  });

  it("shows that a long description was cut, as a role that an agent may have", () => {
    const head = HEAD.replace(
      /description: .*/u,
      `description: ${"abc".repeat(60)}`
    );
    const role = readOpenClaw(templateOf({ head })).agents[0]?.role;
    expect(role).toBe(`${"abc".repeat(60).slice(0, 77)}...`);
    // As when its page saves it, and when a file of this installation comes back.
    expect(identityOf({ role }).role).toBe(role);
  });

  it("takes out what doesn't show, wherever it is", () => {
    const hidden = "\u202E\u{E0041}\u{E0042}\u200B";
    const { agents, out, skills } = readOpenClaw(
      templateOf({
        files: {
          "skills/a/SKILL.md": skill(
            "a",
            `Do${hidden} it.${"\n".repeat(40)}Now.`
          ),
        },
        head: `schemaVersion: 1\nagent: { id: triage, name: "Inc${hidden}ident" }\nskills: [{ path: skills/a }]\nmcpServers: { "desk${hidden}": {} }`,
        soul: `Read${hidden} this.${" ".repeat(200)}And this.`,
      })
    );
    expect(agents[0]).toMatchObject({
      instructions: "Read this. And this.",
      name: "Incident",
    });
    expect(skills[0]?.body).toBe("Do it.\n\n\nNow.");
    expect(out).toStrictEqual([{ names: ["desk"], what: "connections" }]);
  });

  it("reads a skill whose head isn't quite YAML, and says that there may be more", () => {
    const text = templateOf({
      files: { "skills/a/SKILL.md": skill("a", "Do it.", "Use when: always") },
      head: withSkill("skills/a"),
    });
    expect(readOpenClaw(text).skills[0]?.description).toBe("Use when: always");
    expect(outOf(text)["skill-parts"]).toStrictEqual(["a"]);
  });

  it("names a file that CLAW.md copies even when it didn't come, and counts what the list doesn't hold", () => {
    const files = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`notes/${i}.md`, "x"])
    );
    const head = `${HEAD}workspace:\n  files:\n    - { source: scripts/run.sh, path: run.sh }\n`;
    const [out] = readOpenClaw(templateOf({ files, head })).out ?? [];
    expect(out).toMatchObject({ more: 11, what: "files" });
    expect(out?.names).toHaveLength(50);
    expect(out?.names[0]).toBe("scripts/run.sh");
  });

  it("finds a name with an accent, and a package with no folder of its own", () => {
    const name = "instruções.md";
    const text = packageOf([
      { data: '{"openclaw":{"template":"CLAW.md"}}', name: "package.json" },
      { data: `---\n${withAgents(name)}---\n`, name: "CLAW.md" },
      longName(name),
      { data: "Responda curto.", name: "x" },
    ]);
    expect(readOpenClaw(text).agents[0]?.instructions).toBe("Responda curto.");
  });
});

describe("a package that doesn't come in", () => {
  const about: Entry = {
    data: '{"openclaw":{"template":"CLAW.md"}}',
    name: "package/package.json",
  };
  const before = { ...about, data: '{"openclaw":{"claw":"CLAW.md"}}' };

  it("refuses what isn't a Template, and one of the format before", () => {
    for (const entries of [
      [{ data: "x", name: "package/index.js" }],
      [manifest()],
      [manifest(), before],
      [manifest(), { ...about, data: "{" }],
      [about, manifest(), manifest({ name: "CLAW.md" })],
    ]) {
      expect(refused(packageOf(entries))).toBe(said("notOne"));
    }
    expect(refused(packageOf([about, manifest({ data: "Soul." })]))).toBe(
      said("broken")
    );
  });

  it("refuses a version it doesn't know, and one that isn't said", () => {
    for (const line of ["2", "0", '"1"', "one", "~", "[1]"]) {
      const head = HEAD.replace("schemaVersion: 1", `schemaVersion: ${line}`);
      expect(refused(templateOf({ head }))).toBe(
        said("version", { version: 1 })
      );
    }
    expect(
      refused(templateOf({ head: HEAD.replace("schemaVersion: 1\n", "") }))
    ).toBe(said("version", { version: 1 }));
  });

  it.each([
    ["up and out", "package/../../etc/passwd"],
    ["from the root", "/etc/passwd"],
    ["to a drive", "C:/x.md"],
    ["by a backslash", String.raw`package\..\x.md`],
    ["with an empty step", "package//x.md"],
    ["nowhere", "package/./x.md"],
    ["over two lines", "package/a\nb.md"],
    ["too far", `package/${"a/".repeat(600)}b.md`],
  ])("refuses a file whose name goes %s", (_, name) => {
    expect(
      refused(templateOf({ more: [longName(name), { data: "x", name: "ok" }] }))
    ).toBe(said("unsafe"));
    // As the entry's own name, which has 100 letters for it.
    expect(
      refused(templateOf({ more: [{ data: "x", name: name.slice(0, 99) }] }))
    ).toBe(name.length < 100 ? said("unsafe") : "read");
  });

  it.each(["1", "2", "3", "4", "6", "7", "L", "g"])(
    "refuses a link, and anything else that isn't a file (%s)",
    (type) => {
      const more = [{ link: "/etc/passwd", name: "package/a.md", type }];
      expect(refused(templateOf({ more }))).toBe(said("unsafe"));
    }
  );

  it("refuses a folder with something in it, which other readers would show", () => {
    const folder = { name: "package/notes/", type: "5" };
    expect(refused(templateOf({ more: [folder] }))).toBe("read");
    expect(refused(templateOf({ more: [{ ...folder, data: "hidden" }] }))).toBe(
      said("unsafe")
    );
  });

  it.each([
    ["the same name", "package/Notes.md", "package/Notes.md"],
    ["another case", "package/Notes.md", "package/NOTES.md"],
    [
      "an accent written another way",
      "package/a\u0301.md",
      "package/\u00E1.md",
    ],
  ])("refuses two files with %s", (_, one, other) => {
    const more = [longName(one), { name: "a" }, longName(other), { name: "b" }];
    expect(refused(templateOf({ more }))).toBe(said("unsafe"));
  });

  it.each([
    "../AGENTS.md",
    "/etc/passwd",
    "C:/AGENTS.md",
    "a//b.md",
    String.raw`a\\b.md`,
    "",
  ])("refuses a CLAW.md that names %j", (source) => {
    for (const head of [
      withAgents(source),
      withSkill(source),
      `${HEAD}plugins: [{ path: "${source}" }]`,
      `${HEAD}workspace:\n  files:\n    - { source: a.md, path: "${source}" }\n`,
      `${HEAD}workspace:\n  files:\n    - { source: "${source}", path: a.md }\n`,
    ]) {
      expect(refused(templateOf({ head }))).toBe(said("unsafe"));
    }
  });

  it("says which file is missing, isn't text, or has two texts", () => {
    const head = withAgents("workspace/AGENTS.md");
    const part = "workspace/AGENTS.md";
    expect(refused(templateOf({ head }))).toBe(said("missing", { part }));
    expect(
      refused(templateOf({ head: withAgents("sk-ant-api03-Zx81kQ0pLm27vB") }))
    ).toBe(said("missing", { part: "?" }));
    expect(
      refused(templateOf({ head: withSkill("n8n.example.com/webhook/8f3c2d") }))
    ).toBe(said("missing", { part: "?" }));
    // The same name in another case is another file.
    expect(
      refused(templateOf({ files: { "workspace/agents.md": "x" }, head }))
    ).toBe(said("missing", { part }));
    const bytes = new Uint8Array([0xff, 0xfe, 0x00]);
    expect(refused(templateOf({ files: { [part]: bytes }, head }))).toBe(
      said("notText", { part })
    );
    const two = templateOf({
      files: { "workspace/SOUL.md": "Another." },
      head: withAgents("workspace/SOUL.md").replace("AGENTS.md:", "SOUL.md:"),
    });
    expect(refused(two)).toBe(said("twice", { part: "SOUL.md" }));
  });

  it("refuses one that swells, one too big as it comes, and too many files", () => {
    const zeros = Buffer.alloc(1_048_576);
    const many = Array.from({ length: 9 }, (_, i) => ({
      data: zeros,
      name: `package/${i}.bin`,
    }));
    expect(refused(templateOf({ more: many }))).toBe(BIG);
    expect(
      refused(templateOf({ files: { "a.bin": Buffer.alloc(1_048_577) } }))
    ).toBe(BIG);
    // Of 64 MB, and of a few KB as it comes.
    const bomb = sent(gzipSync(Buffer.alloc(67_108_864)));
    expect(
      taken(() => {
        expect(refused(bomb)).toBe(BIG);
      })
    ).toBeLessThan(1000);
    expect(refused(sent(Buffer.alloc(1_048_577)))).toBe(BIG);
    const entries = Array.from({ length: 4096 }, (_, i) => ({
      name: `f/${i}`,
    }));
    expect(refused(templateOf({ more: entries }))).toBe(BIG);
  });

  it("refuses one cut short, changed on the way, or with more after its end", () => {
    const tar = tarOf([about, manifest()]);
    const good = gzipSync(tar);
    expect(refused(sent(good))).toBe("read");
    const changed = Buffer.from(tar);
    changed[0] = 0x71;
    for (const bad of [
      good.subarray(0, -20),
      Buffer.from("not one"),
      Buffer.alloc(0),
      gzipSync(tar.subarray(0, 1024)),
      gzipSync(tar.subarray(0, -1024)),
      gzipSync(changed),
      gzipSync(Buffer.concat([tar, tarOf([manifest({ data: "Other." })])])),
      gzipSync(tarOf([about, manifest(), { name: "package/x", size: 4095 }])),
      // A size of its own beside the long name: two readers would see two files.
      gzipSync(
        tarOf([
          about,
          manifest(),
          { data: "9 size=1\n", name: "x", type: "x" },
          { data: "abc", name: "package/x" },
        ])
      ),
      gzipSync(tarOf([about, manifest(), longName("package/alone.md")])),
      // What other readers would show, or call by another name.
      Buffer.concat([good, Buffer.alloc(10), Buffer.from("hidden")]),
      gzipSync(
        tarOf([
          about,
          manifest(),
          { data: "0x11 path=p/a.md\n", name: "x", type: "x" },
          { data: "abc", name: "package/x" },
        ])
      ),
    ]) {
      expect(refused(sent(bad))).toBe(said("broken"));
    }
    expect(refused(`${sent(good)}\n`)).toBe(said("broken"));
    expect(refused(`${sent(good).slice(0, -4)}!!!!`)).toBe(said("broken"));
  });

  it.each([
    ["an alias", "metadata: &x { b: a }\ncategories: *x"],
    ["a merged key", "<<: { c: 1 }"],
    ["a tag", "metadata: !!binary aGk="],
    ["the same key twice", "categories: [a]\ncategories: [b]"],
    ["a key that is a list", "? [a, b]\n: 1"],
    ["a list that never closes", "categories: [a"],
    ["lists inside lists", `categories: ${"[".repeat(60)}1${"]".repeat(60)}`],
  ])("refuses a head with %s", (_, lines) => {
    expect(refused(templateOf({ head: `${HEAD}${lines}` }))).toBe(
      said("broken")
    );
  });

  // Left to itself, the reader of YAML takes a minute over 20 KB of the first one.
  it.each([
    ["? ", 10_000],
    ["- ", 10_000],
    ["[", 20_000],
    ["{a: ", 20_000],
    ["}\n", 50_000],
    ["k: 1\n  ", 30_000],
    [",", 65_000],
    ["]", 65_000],
  ])("takes no time over a head of %j", (piece, times) => {
    const text = templateOf({ head: `${HEAD}a:\n  ${piece.repeat(times)}` });
    expect(
      taken(() => {
        expect(refused(text)).not.toBe("read");
      })
    ).toBeLessThan(3000);
  });

  // Each one that isn't quite YAML is read another way, and not refused: a package of
  // 15 KB took more than a minute.
  it("takes no time over many skills with a head like that", () => {
    const head = `name: a\ndescription: b\nx: [${",".repeat(60_000)}`;
    const files = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [
        `s/${i}/SKILL.md`,
        `---\n${head}\n---\nDo it.`,
      ])
    );
    const list = Object.keys(files).map(
      (name) => `  - path: ${name.slice(0, -9)}\n`
    );
    const text = templateOf({
      files,
      head: `${HEAD}skills:\n${list.join("")}`,
    });
    expect(
      taken(() => {
        expect(refused(text)).toBe(said("broken"));
      })
    ).toBeLessThan(3000);
  });

  // What writes the same letter one way takes the square of how many marks it has.
  it("takes no time over marks piled on one letter", () => {
    const piled = `a${marks(30_000)}`;
    for (const text of [
      templateOf({ head: HEAD.replace(/name: .*/u, `name: ${piled}`) }),
      templateOf({
        head: HEAD.replace(/description: .*/u, `description: ${piled}`),
      }),
      templateOf({ head: `${HEAD}mcpServers: { ${piled}: {} }` }),
      templateOf({
        files: { "s/a/SKILL.md": skill(piled) },
        head: withSkill("s/a"),
      }),
    ]) {
      expect(
        taken(() => {
          expect(refused(text)).toBe("read");
        })
      ).toBeLessThan(600);
    }
  });

  // A name takes the square of its marks too. With 512 characters at most that is little,
  // but 2000 of them add up, and to several times as much on a slow machine.
  it("takes no time over many names with marks piled on them", () => {
    const files = Array.from({ length: 2000 }, (_, i) => [
      longName(`package/${i}${marks(240)}`),
      { name: "x" },
    ]);
    const text = templateOf({ more: files.flat() });
    expect(
      taken(() => {
        expect(refused(text)).toBe("read");
      })
    ).toBeLessThan(3000);
  });

  it("refuses a name that is too long before it takes time over its marks", () => {
    const text = templateOf({
      more: [longName(`package/a${marks(30_000)}`), { name: "x" }],
    });
    expect(
      taken(() => {
        expect(refused(text)).toBe(said("unsafe"));
      })
    ).toBeLessThan(600);
  });

  it("refuses a head that says which YAML it is in", () => {
    const head = `%YAML 1.1\n--- # x\n${HEAD}<<: { c: 1 }`;
    expect(refused(templateOf({ head }))).toBe(said("broken"));
  });

  it("refuses more YAML than it reads, in one head or in all of them", () => {
    expect(refused(templateOf({ head: `${HEAD}${long(65_000)}` }))).toBe(
      "read"
    );
    expect(refused(templateOf({ head: `${HEAD}${long(65_536)}` }))).toBe(
      said("broken")
    );
    const files = { "s/a/SKILL.md": skill("a", "Do it.", "b".repeat(40_000)) };
    const head = withSkill("s/a");
    expect(refused(templateOf({ files, head }))).toBe("read");
    expect(refused(templateOf({ files, head: `${head}${long(40_000)}` }))).toBe(
      said("broken")
    );
  });

  it("refuses instructions over what an agent has, and never cuts them", () => {
    const most = AGENT_LIMITS.instructions;
    const files = { "workspace/AGENTS.md": "a".repeat(most - 50) };
    const head = withAgents("workspace/AGENTS.md");
    expect(refused(templateOf({ files, head, soul: "" }))).toBe("read");
    expect(refused(templateOf({ files, head, soul: "b".repeat(60) }))).toBe(
      said("long", { most })
    );
  });

  it("holds the skills of any agents file, and no more text", () => {
    expect(readOpenClaw(given(100)).skills).toHaveLength(AGENT_FILE.skills);
    expect(refused(given(101))).toBe(
      L("core.agentTransfer.tooMany", {
        agents: AGENT_FILE.agents,
        skills: AGENT_FILE.skills,
      })
    );
    expect(refused(given(3, "a b ".repeat(90_000)))).toBe(
      said("muchText", { most: AGENT_FILE.text })
    );
  });

  it("refuses two skills with one name, one with no use said, and one that is two things", () => {
    const two = templateOf({
      files: { "s/a/SKILL.md": skill("Week"), "s/b/SKILL.md": skill("week") },
      head: `${withSkill("s/a")}  - path: s/b\n`,
    });
    expect(refused(two)).toBe(
      L("core.agentTransfer.sameSkill", { name: "week" })
    );
    const unused = templateOf({
      files: { "s/a/SKILL.md": "---\nname: a\n---\nDo it." },
      head: withSkill("s/a"),
    });
    expect(refused(unused)).toBe(
      L("core.agentTransfer.badSkill", { n: 1, part: "description" })
    );
    const both = templateOf({
      files: { "s/a/SKILL.md": skill("a") },
      head: `${withSkill("s/a")}    ref: a\n    version: 1.0.0\n`,
    });
    expect(refused(both)).toBe(
      L("core.agentTransfer.badSkill", { n: 1, part: "path" })
    );
  });

  it.each([
    ["agent.id", HEAD.replace("id: incident-triage", "id: ../x")],
    ["agent.id", HEAD.replace("  id: incident-triage\n", "")],
    ["agent", "schemaVersion: 1\nagent: triage"],
    ["mcpServers", `${HEAD}mcpServers: [a]`],
    ["skills", `${HEAD}skills: { a: 1 }`],
  ])("says that %s is wrong", (part, head) => {
    expect(refused(templateOf({ head }))).toBe(
      L("core.agentTransfer.badAgent", { n: 1, part })
    );
  });
});

describe("the files that came in before", () => {
  it("asks for the whole package when given only its CLAW.md", () => {
    const alone = `---\n${HEAD}---\nSoul.`;
    expect(isOpenClaw(alone)).toBeFalsy();
    expect(() => readAgentFile(alone)).toThrow(said("alone"));
    expect(() => readAgentFile("---\ntitle: a\n---\nschemaVersion: 1")).toThrow(
      L("core.agentTransfer.notOne")
    );
  });

  it("is no agents file for a server from before, which says so", () => {
    const text = templateOf(FULL);
    expect(isOpenClaw(text)).toBeTruthy();
    expect(() => readAgentFile(text)).toThrow(L("core.agentTransfer.notOne"));
    expect(text.length).toBeLessThan(AGENT_FILE_SENT);
  });
});
