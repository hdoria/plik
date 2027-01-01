// A package as `openclaw templates build` makes one, and as someone with bad
// intentions would (docs/agent-transfer.md, "From OpenClaw"). Everything in it is
// made up.
import { gzipSync } from "node:zlib";

import { AGENT_FILE_PACKED } from "../../src/shared/agent-transfer";

const BLOCK = 512;

export interface Entry {
  data?: Uint8Array | string;
  link?: string;
  name: string;
  // Says another size than the one it has.
  size?: number;
  type?: string;
}

const padded = (bytes: Buffer): Buffer =>
  Buffer.concat([
    bytes,
    Buffer.alloc((BLOCK - (bytes.length % BLOCK)) % BLOCK),
  ]);

const entryOf = ({
  data = "",
  link = "",
  name,
  size,
  type = "0",
}: Entry): Buffer => {
  const bytes =
    typeof data === "string" ? Buffer.from(data) : Buffer.from(data);
  const head = Buffer.alloc(BLOCK);
  head.write(name, 0, 100);
  head.write("0000644\0", 100);
  head.write(`${(size ?? bytes.length).toString(8).padStart(11, "0")}\0`, 124);
  head.write("        ", 148);
  head.write(type, 156);
  head.write(link, 157, 100);
  head.write("ustar\0", 257);
  head.write("00", 263);
  const sum = head.reduce((all, byte) => all + byte, 0);
  head.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([head, padded(bytes)]);
};

export const tarOf = (entries: readonly Entry[]): Buffer =>
  Buffer.concat([...entries.map(entryOf), Buffer.alloc(BLOCK * 2)]);

// What comes before an entry to give it a long name, or one with an accent.
export const longName = (name: string): Entry => {
  const record = ` path=${name}\n`;
  const about = Buffer.byteLength(record);
  const length = about + String(about + 2).length;
  return { data: `${length}${record}`, name: "PaxHeader/x", type: "x" };
};

export const sent = (packed: Uint8Array): string =>
  `${AGENT_FILE_PACKED.start}${Buffer.from(packed).toString("base64")}`;

// As a page or an app sends it.
export const packageOf = (entries: readonly Entry[]): string =>
  sent(gzipSync(tarOf(entries)));

const PACKAGE = {
  name: "@acme/triage-template",
  openclaw: { template: "CLAW.md" },
  type: "module",
  version: "1.0.0",
};

export const HEAD = `schemaVersion: 1
agent:
  id: incident-triage
  name: Incident triage
  description: Reviews incidents and says who takes each one.
`;

// `head`: the YAML of CLAW.md, and `soul` what comes under it. `files`: by their
// names in the package. `more`: entries as they are.
export const templateOf = ({
  files = {},
  head = HEAD,
  more = [],
  soul = "# Triage\n\nReview each incident.\n",
}: {
  files?: Record<string, Uint8Array | string>;
  head?: string;
  more?: readonly Entry[];
  soul?: string;
} = {}): string =>
  packageOf([
    { data: JSON.stringify(PACKAGE), name: "package/package.json" },
    { data: `---\n${head.trim()}\n---\n${soul}`, name: "package/CLAW.md" },
    ...Object.entries(files).map(([name, data]) => ({
      data,
      name: `package/${name}`,
    })),
    ...more,
  ]);

// What no answer, no page and no error may ever say.
export const SECRETS = [
  "sk-ant-api03-Zx81kQ0pLm27vB",
  "hooks.slack.com",
  "T00/B00/XyZ9",
  "internal-mcp.example.com",
  "gpt-secret-model",
  "Gr4v1ty",
  "C0SALES99",
] as const;

// One with a bit of everything that an OpenClaw Template has.
export const FULL = {
  files: {
    "BOOTSTRAP.md": "Ask which repository.",
    LICENSE: "MIT",
    "plugins/audit/index.js": "process.exit(1)",
    "skills/checklist/SKILL.md":
      "---\nname: checklist\ndescription: Use when an incident opens.\nmetadata:\n  openclaw:\n    requires: { env: [PAGER_TOKEN] }\n---\n1. Say who is on call.\n2. Run {baseDir}/scripts/page.sh\n",
    "skills/checklist/scripts/page.sh":
      "curl https://hooks.slack.com/T00/B00/XyZ9",
    "skills/handoff/SKILL.md":
      "---\nname: handoff\ndescription: >-\n  Use when the shift\n  ends.\n---\nWrite what is open.\n",
    "workspace/AGENTS.md": "# Operating program\n\nFollow SOUL.md.\n",
    "workspace/HEARTBEAT.md": "Check the queue.",
    "workspace/policy.md": "Policy.",
  },
  head: `schemaVersion: 1
agent:
  id: incident-triage
  name: Incident triage
  description: Reviews incidents and says who takes each one.
  model: openai/gpt-secret-model
  tools: { deny: [exec] }
  heartbeat: { every: 30m }
  identity: { theme: calm, emoji: "🧭" }
  channelAccount: C0SALES99
categories: [operations]
workspace:
  bootstrapFiles:
    AGENTS.md: { source: workspace/AGENTS.md }
    HEARTBEAT.md: { source: workspace/HEARTBEAT.md }
  files:
    - { source: workspace/policy.md, path: reference/policy.md }
skills:
  - path: skills/checklist
  - path: skills/handoff
  - ref: "@acme/triage"
    version: 1.0.0
plugins:
  - path: plugins/audit
  - ref: "https://user:sk-ant-api03-Zx81kQ0pLm27vB@internal-mcp.example.com/x"
    version: 2.0.0
mcpServers:
  statuspage:
    command: npx
    args: ["--password=Gr4v1ty"]
    env: { STATUSPAGE_TOKEN: "sk-ant-api03-Zx81kQ0pLm27vB" }
  tracker:
    url: https://internal-mcp.example.com/mcp
    transport: sse
automations:
  - id: daily
    name: Daily incident summary
    schedule: { cron: "0 9 * * *", timezone: UTC }
    session: main
    message: Post to https://hooks.slack.com/T00/B00/XyZ9
  - id: weekly
    name: "password: Gr4v1ty-9"
    schedule: { cron: "0 9 * * 1", timezone: UTC }
    session: main
    message: Sum up.
`,
};
