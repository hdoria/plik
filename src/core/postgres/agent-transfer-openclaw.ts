// An agent from OpenClaw: its Template, the .tgz that `openclaw templates build`
// makes of one agent (docs/agent-transfer.md, "From OpenClaw"). Here it becomes what
// any agents file is once read, and goes on by the same rules. It was made by anyone:
// nothing in it is opened, run or fetched, and of what stays out only the names leave
// this file. A model, a command, an address, a header or a variable never does.
import path from "node:path";

import { isMap, isScalar, isSeq, parseDocument } from "yaml";

import {
  AGENT_FILE,
  AGENT_FILE_OUT,
  AGENT_FILE_PACKED,
} from "../../shared/agent-transfer";
import type { AgentFileOut } from "../../shared/agent-transfer";
import { AGENT_LIMITS, colorOf, HANDLE, handleFrom } from "../../shared/agents";
import { frontmatter } from "../../shared/skill-import";
import { isRecord } from "../ai/service";
import { filesInTgz, isPlainPath, TarError } from "../tar";
import type { TarProblem } from "../tar";
import { identityOf } from "./agent-identity";
import { findingsIn } from "./agent-transfer-findings";
import {
  badAgent,
  badSkill,
  checkOnce,
  cut,
  identityPart,
  oneLine,
  refuse,
  refuseNaming,
  seenText,
  skillFrom,
  tooMany,
} from "./agent-transfer-format";
import type { AgentsRead, FileAgent, FileSkill } from "./agent-transfer-format";

// The only one there is, in OpenClaw 2026.12.25.
const SCHEMA = 1;
const MANIFEST = "CLAW.md";
// What OpenClaw takes of a package that someone sends it.
const CAPS = {
  entries: 4096,
  file: 1_048_576,
  packed: AGENT_FILE_PACKED.bytes,
  total: 8_388_608,
} as const;
// Characters of YAML in all of the package, whose reader takes its time, above all
// over what isn't quite YAML.
const YAML_MOST = 65_536;
// Of what goes on one line, the most that is cleaned: marks piled on one letter take
// the square of how many they are.
const LINE_MOST = 2000;
const DEPTH = 32;
const NAMES_MOST = 50;
const NAME_CHARS = 80;
const AGENT_ID = /^[a-z][a-z0-9_-]{0,63}$/u;
// A name in ClawHub. Anything else there could be an address, with what opens it.
const HUB_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
// What the agent is told at each start, in the order OpenClaw has them.
const TOLD = ["AGENTS.md", "SOUL.md", "IDENTITY.md", "TOOLS.md"] as const;
const HEARTBEAT = "HEARTBEAT.md";
// Fields of the agent that an installation here decides for itself.
const SETTINGS = [
  "groupChat",
  "humanDelay",
  "memory",
  "model",
  "recommendedPrompts",
  "sandbox",
  "tools",
];
// What a skill says of itself. Any other field is what it needs, or how it starts.
const SKILL_SAYS = new Set([
  "author",
  "description",
  "homepage",
  "license",
  "name",
  "version",
]);

type What = AgentFileOut["what"];
type Files = ReadonlyMap<string, Uint8Array>;

const PROBLEMS: Record<TarProblem, string> = {
  big: "shared.agentTransfer.packageTooBig",
  broken: "core.agentTransfer.openclaw.broken",
  unsafe: "core.agentTransfer.openclaw.unsafe",
};
const notOne = (): never => refuse("core.agentTransfer.openclaw.notOne");
const damaged = (): never => refuse(PROBLEMS.broken);
const unsafe = (): never => refuse(PROBLEMS.unsafe);

const short = (value: unknown): unknown =>
  typeof value === "string" ? cut(value, LINE_MOST) : value;
const lineOf = (value: unknown): string => oneLine(short(value));

// An address, also without its "https://", who is at one, and a signed token.
const PLACE =
  /:\/\/|[^\s/]@[^\s/]|(?<![^\s"'(=])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?\/|\beyJ[\w-]+\.[\w-]+/u;

// A name of the package, to show. None when it looks like a password, an address or
// a telephone: whoever knows the address of a hook can use it. All of it is looked
// at, since what is cut could be what gives it away.
const shownName = (name: unknown): string | undefined => {
  const line = lineOf(name);
  const { findings } = findingsIn([{ text: line, where: "" }], []);
  return line === "" || PLACE.test(line) || findings.length > 0
    ? undefined
    : cut(line, NAME_CHARS);
};
const refusePart = (key: string, part: string): never =>
  refuseNaming(key, "part", shownName(part) ?? "?");

export const isOpenClaw = (text: string): boolean =>
  text.startsWith(AGENT_FILE_PACKED.start);

const unpack = (text: string): Files => {
  const base64 = text.slice(AGENT_FILE_PACKED.start.length);
  if (base64.length > Math.ceil(CAPS.packed / 3) * 4) {
    refuse(PROBLEMS.big);
  }
  const packed = Buffer.from(base64, "base64");
  // Two texts of the same bytes would be two imports.
  if (packed.toString("base64") !== base64) {
    damaged();
  }
  try {
    return filesInTgz(packed, CAPS);
  } catch (error) {
    if (error instanceof TarError) {
      return refuse(PROBLEMS[error.problem]);
    }
    throw error;
  }
};

const decoded = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .replaceAll("\r\n", "\n");
  } catch {
    return undefined;
  }
};

const textOf = (bytes: Uint8Array, part: string): string =>
  decoded(bytes) ?? refusePart("core.agentTransfer.openclaw.notText", part);

// ---------- YAML ----------

// The value of a part of the document, as JSON would have it, or nothing. Not by the
// package's own toJS, which takes seconds over a hundred keys inside keys. An alias
// is none of the three.
const plain = (node: unknown, depth = 0): unknown => {
  if (node === null || node === undefined) {
    return null;
  }
  if (
    depth > DEPTH ||
    !(isScalar(node) || isMap(node) || isSeq(node)) ||
    node.anchor !== undefined ||
    node.tag !== undefined
  ) {
    return damaged();
  }
  if (isScalar(node)) {
    return node.value;
  }
  if (isSeq(node)) {
    return node.items.map((item) => plain(item, depth + 1));
  }
  const fields = new Map<string, unknown>();
  for (const { key, value } of node.items) {
    const name = isScalar(key) ? String(plain(key, depth + 1)) : damaged();
    // Of two values for the same field, no one can tell which one counts.
    if (name === "<<" || fields.has(name)) {
      damaged();
    }
    fields.set(name, plain(value, depth + 1));
  }
  // Each one a field of its own, whatever its name.
  return Object.fromEntries(fields);
};

type Yaml = (text: string) => Record<string, unknown> | undefined;

// Nothing when it isn't YAML. What its reader says could quote the file.
const yamlIn = (text: string): Record<string, unknown> | undefined => {
  let contents: unknown;
  try {
    // `uniqueKeys` compares each key with all the others.
    const document = parseDocument(text, {
      prettyErrors: false,
      uniqueKeys: false,
    });
    // By a version of its own, the same words would say something else.
    if (
      document.errors.length > 0 ||
      document.directives?.yaml.explicit === true
    ) {
      return undefined;
    }
    ({ contents } = document);
  } catch {
    // Too deep for it.
    return undefined;
  }
  const value = plain(contents);
  return isRecord(value) ? value : undefined;
};

// For one package, all of it together.
const yamlOf = (): Yaml => {
  let left = YAML_MOST;
  return (text) => {
    left -= text.length;
    return left < 0 ? damaged() : yamlIn(text);
  };
};

const headed = (text: string): { body: string; head: string } | undefined => {
  const start = text.replace(/^\uFEFF/u, "");
  const end = start.startsWith("---\n") ? /\n---(?:\n|$)/u.exec(start) : null;
  return end === null
    ? undefined
    : {
        body: start.slice(end.index + end[0].length),
        head: start.slice(4, Math.max(4, end.index)),
      };
};

// ---------- What stays ----------

class Out {
  private readonly all = new Map<What, { names: Set<string>; said: number }>();

  // `name`: what the package calls it, or only which one it was.
  add(what: What, name: unknown, n: number): void {
    const kept = this.all.get(what) ?? { names: new Set<string>(), said: 0 };
    this.all.set(what, kept);
    kept.said += 1;
    if (kept.said <= NAMES_MOST) {
      kept.names.add(shownName(name) ?? `#${n}`);
    }
  }

  list(): AgentFileOut[] {
    return AGENT_FILE_OUT.flatMap((what) => {
      const { names, said = 0 } = this.all.get(what) ?? {};
      const more = said - NAMES_MOST;
      return names === undefined
        ? []
        : [{ names: [...names], what, ...(more > 0 ? { more } : {}) }];
    });
  }
}

// ---------- The package ----------

interface Package {
  body: string;
  files: Files;
  head: Record<string, unknown>;
  out: Out;
  // Files that are spoken for, by their whole names.
  read: Set<string>;
  // "package/", as OpenClaw makes it, or nothing.
  root: string;
  yaml: Yaml;
}

const recordOr = (value: unknown, part: string): Record<string, unknown> => {
  if (value === undefined || value === null) {
    return {};
  }
  return isRecord(value) ? value : badAgent(1, part);
};
const listOr = (value: unknown, part: string): unknown[] => {
  if (value === undefined || value === null) {
    return [];
  }
  const list = Array.isArray(value) ? value : badAgent(1, part);
  return list.length > CAPS.entries ? refuse(PROBLEMS.big) : list;
};

const manifestIn = (files: Files): Package => {
  const found = [...files.keys()].filter(
    (name) =>
      path.posix.basename(name) === MANIFEST && name.split("/").length < 3
  );
  const [name = ""] = found.length === 1 ? found : [];
  const root = name.slice(0, -MANIFEST.length);
  const manifest = files.get(name) ?? notOne();
  const told = files.get(`${root}package.json`) ?? notOne();
  let about: unknown;
  try {
    about = JSON.parse(textOf(told, "package.json"));
  } catch {
    notOne();
  }
  const openclaw = isRecord(about) ? about.openclaw : undefined;
  if (!isRecord(openclaw) || openclaw.template !== MANIFEST) {
    notOne();
  }
  const { body, head } = headed(textOf(manifest, MANIFEST)) ?? damaged();
  const yaml = yamlOf();
  const fields = yaml(head) ?? damaged();
  if (fields.schemaVersion !== SCHEMA) {
    refuse("core.agentTransfer.openclaw.version", { version: SCHEMA });
  }
  return {
    body,
    files,
    head: fields,
    out: new Out(),
    read: new Set([name, `${root}package.json`]),
    root,
    yaml,
  };
};

// A file that CLAW.md names. It has to be one of the package's own.
const named = (from: Package, value: unknown, part: string): string => {
  const source = typeof value === "string" ? value : badAgent(1, part);
  return isPlainPath(source) ? `${from.root}${source}` : unsafe();
};

const fileAt = (from: Package, name: string): string => {
  const shown = name.slice(from.root.length);
  const bytes =
    from.files.get(name) ??
    refusePart("core.agentTransfer.openclaw.missing", shown);
  from.read.add(name);
  return textOf(bytes, shown);
};

const setOut = (from: Package, what: What, names: readonly unknown[]): void => {
  for (const [i, name] of names.entries()) {
    from.out.add(what, name, i + 1);
  }
};

const isSaid = (value: unknown): boolean =>
  !(
    value === undefined ||
    value === null ||
    (Array.isArray(value) && value.length === 0) ||
    (isRecord(value) && Object.keys(value).length === 0)
  );

// Of a record, the fields that this reader has no use for.
const others = (
  value: Record<string, unknown>,
  known: readonly string[]
): string[] => Object.keys(value).filter((key) => !known.includes(key));

// All that the agent is told at a start, as one text. With more than one part each
// has its name over it, since the parts speak of each other by those names.
function instructionsIn(from: Package): string {
  const workspace = recordOr(from.head.workspace, "workspace");
  const files = recordOr(workspace.bootstrapFiles, "workspace.bootstrapFiles");
  const sourceOf = (name: string): string | undefined => {
    const file = files[name];
    return file === undefined || file === null
      ? undefined
      : named(
          from,
          recordOr(file, name).source,
          `workspace.bootstrapFiles.${name}`
        );
  };
  const parts = TOLD.flatMap((name) => {
    const source = sourceOf(name);
    const declared = source === undefined ? "" : fileAt(from, source);
    const soul = name === "SOUL.md" ? from.body : "";
    if (source !== undefined && soul.trim() !== "") {
      refuseNaming("core.agentTransfer.openclaw.twice", "part", name);
    }
    const text = seenText(declared + soul).trim();
    return text === "" ? [] : [{ name, text }];
  });
  const beat = sourceOf(HEARTBEAT);
  if (beat !== undefined) {
    from.read.add(beat);
    from.out.add("routines", HEARTBEAT, 1);
  }
  setOut(
    from,
    "unknown",
    [
      ...others(workspace, ["bootstrapFiles", "files"]),
      ...others(files, [...TOLD, HEARTBEAT]),
    ].map((key) => `workspace.${key}`)
  );
  for (const file of listOr(workspace.files, "workspace.files")) {
    const { path: target, source } = recordOr(file, "workspace.files");
    named(from, target, "workspace.files");
    // A package from ClawHub may come without the programs it names.
    if (!from.files.has(named(from, source, "workspace.files"))) {
      from.out.add("files", source, 1);
    }
  }
  return parts.length === 1
    ? (parts[0]?.text ?? "")
    : parts.map(({ name, text }) => `# ${name}\n\n${text}`).join("\n\n");
}

const nameOf = (...given: unknown[]): string =>
  given
    .map((value) => cut(lineOf(value), AGENT_LIMITS.name))
    .find((name) => name !== "") ?? badAgent(1, "agent.name");

// One line of it, and a sign that there was more: three dots, as a role keeps them.
const roleOf = (description: unknown): string => {
  const line = lineOf(description);
  return line.length > AGENT_LIMITS.role
    ? `${cut(line, AGENT_LIMITS.role - 3)}...`
    : line;
};

function agentIn(from: Package): FileAgent {
  const agent = isRecord(from.head.agent)
    ? from.head.agent
    : badAgent(1, "agent");
  const key =
    typeof agent.id === "string" && AGENT_ID.test(agent.id)
      ? agent.id
      : badAgent(1, "agent.id");
  const identity = recordOr(agent.identity, "agent.identity");
  const name = nameOf(agent.name, identity.name, key);
  const instructions =
    identityPart("instructions", instructionsIn(from)) ??
    refuse("core.agentTransfer.openclaw.long", {
      most: AGENT_LIMITS.instructions,
    });
  if (isSaid(agent.heartbeat)) {
    from.out.add("routines", "heartbeat", 1);
  }
  setOut(from, "settings", [
    ...SETTINGS.filter((field) => isSaid(agent[field])),
    ...["avatar", "emoji", "theme"]
      .filter((field) => isSaid(identity[field]))
      .map((field) => `identity.${field}`),
    ...(isSaid(agent.name) &&
    isSaid(identity.name) &&
    agent.name !== identity.name
      ? ["identity.name"]
      : []),
  ]);
  setOut(from, "unknown", [
    ...others(agent, [
      ...SETTINGS,
      "description",
      "heartbeat",
      "id",
      "identity",
      "name",
    ]).map((field) => `agent.${field}`),
    ...others(identity, ["avatar", "emoji", "name", "theme"]).map(
      (field) => `agent.identity.${field}`
    ),
  ]);
  const handle = [key, handleFrom(key), handleFrom(name)].find((one) =>
    HANDLE.test(one)
  );
  return {
    ...identityOf({}),
    ...instructions,
    handle: handle ?? "agent",
    key,
    look: { color: colorOf(key) },
    name,
    role: roleOf(agent.description),
  };
}

const inside = (from: Package, folder: string): string[] => {
  const start = `${folder}/`;
  return [...from.files.keys()].filter((name) => name.startsWith(start));
};

// What SKILL.md says. Its head is YAML, and many are written by hand as if each line
// were only a name and a text: those are read as the skills page reads them.
const skillText = (
  text: string,
  yaml: Yaml
): { body: string; fields: Record<string, unknown> } => {
  const parts = headed(text);
  const fields = parts === undefined ? undefined : yaml(parts.head);
  if (parts !== undefined && fields !== undefined) {
    return { body: parts.body, fields };
  }
  const { body, ...said } = frontmatter(text);
  // What else its head says, no one knows.
  return { body, fields: { ...said, unread: true } };
};

function skillIn(
  from: Package,
  value: unknown,
  n: number,
  key: string
): FileSkill {
  const folder = named(from, value, "skills");
  const { body, fields } = skillText(
    fileAt(from, `${folder}/SKILL.md`),
    from.yaml
  );
  const skill = skillFrom(
    {
      body,
      description: fields.description,
      name: short(fields.name ?? path.posix.basename(folder)),
    },
    n,
    [key]
  );
  let partial = Object.keys(fields).some((field) => !SKILL_SAYS.has(field));
  for (const name of inside(from, folder)) {
    partial ||= !from.read.has(name);
    from.read.add(name);
  }
  if (partial) {
    from.out.add("skill-parts", skill.name, n);
  }
  return skill;
}

// A skill or a plugin is a folder of the package, or a name in ClawHub.
const hubName = (value: Record<string, unknown>): string =>
  typeof value.ref === "string" && HUB_NAME.test(value.ref) ? value.ref : "";

function skillsIn(from: Package, key: string): FileSkill[] {
  const listed = listOr(from.head.skills, "skills");
  if (listed.length > AGENT_FILE.skills) {
    tooMany();
  }
  return listed.flatMap((value, i) => {
    const entry = isRecord(value) ? value : badSkill(i + 1, "skills");
    if (Object.hasOwn(entry, "path") === Object.hasOwn(entry, "ref")) {
      badSkill(i + 1, "path");
    }
    if (Object.hasOwn(entry, "ref")) {
      from.out.add("skills", hubName(entry), i + 1);
      return [];
    }
    return [skillIn(from, entry.path, i + 1, key)];
  });
}

function pluginsOut(from: Package): void {
  for (const [i, value] of listOr(from.head.plugins, "plugins").entries()) {
    const plugin = recordOr(value, "plugins");
    if (plugin.path === undefined) {
      from.out.add("plugins", hubName(plugin), i + 1);
    } else {
      const folder = named(from, plugin.path, "plugins");
      for (const name of inside(from, folder)) {
        from.read.add(name);
      }
      from.out.add("plugins", path.posix.basename(folder), i + 1);
    }
  }
}

function restOut(from: Package): void {
  const { files, head, read, root } = from;
  setOut(
    from,
    "connections",
    Object.keys(recordOr(head.mcpServers, "mcpServers"))
  );
  setOut(
    from,
    "routines",
    listOr(head.automations, "automations").map((value) => {
      const job = recordOr(value, "automations");
      return job.name ?? job.id;
    })
  );
  setOut(
    from,
    "settings",
    ["categories", "metadata"].filter((field) => isSaid(head[field]))
  );
  setOut(
    from,
    "unknown",
    others(head, [
      "agent",
      "automations",
      "categories",
      "mcpServers",
      "metadata",
      "plugins",
      "schemaVersion",
      "skills",
      "workspace",
    ])
  );
  const first = `${root}BOOTSTRAP.md`;
  if (files.has(first)) {
    read.add(first);
    from.out.add("first-run", "BOOTSTRAP.md", 1);
  }
  setOut(
    from,
    "files",
    [...files.keys()]
      .filter((name) => !read.has(name))
      .map((name) => (name.startsWith(root) ? name.slice(root.length) : name))
  );
}

// What the package holds, or a Refusal that says what is wrong with it.
export function readOpenClaw(text: string): AgentsRead {
  const from = manifestIn(unpack(text));
  const agent = agentIn(from);
  const skills = skillsIn(from, agent.key);
  pluginsOut(from);
  restOut(from);
  checkOnce(
    skills.map(({ name }) => name),
    "core.agentTransfer.sameSkill"
  );
  const written = skills.reduce(
    (sum, { body, description }) => sum + body.length + description.length,
    agent.instructions.length
  );
  if (written > AGENT_FILE.text) {
    refuse("core.agentTransfer.openclaw.muchText", { most: AGENT_FILE.text });
  }
  return {
    agents: [agent],
    channels: [],
    from: "openclaw",
    left: [],
    out: from.out.list(),
    routines: [],
    skills,
    stays: [],
  };
}
