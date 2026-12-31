// The file where a team waits for the owner (src/server/ready-team-file.ts): who
// reads it, what a stop midway leaves, and that its text is never printed.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { checkAgentsText } from "../ops/agents-file";
import { readAgentFile } from "../src/core/postgres/agent-transfer-format";
import { teamId } from "../src/core/postgres/ready-team";
import {
  AGENT_FILE_BYTES,
  agentFileText,
  givenTeam,
  READY_TEAM_FILE,
  readyTeamFile,
  teamText,
} from "../src/server/ready-team-file";
import { AGENT_FILE } from "../src/shared/agent-transfer";
import { L } from "../src/shared/lang";

const why = (look: (text: string) => unknown, text: string): string => {
  try {
    look(text);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "no reason";
  }
};

const payroll = {
  agents: ["lia"],
  body: "x",
  description: "y",
  name: "payroll",
};
// What comes on the standard input, one part after the other, as in a pipe.
const comes = (parts: string[]): void => {
  const slow = async function* slow(): AsyncGenerator<Buffer> {
    for (const part of parts) {
      // oxlint-disable-next-line no-await-in-loop -- one part after the other, as in a pipe
      await setTimeout(5);
      yield Buffer.from(part);
    }
  };
  Object.defineProperty(process, "stdin", {
    configurable: true,
    value: Readable.from(slow()),
  });
};
const fileWith = (more: object): Buffer =>
  Buffer.from(
    JSON.stringify({
      agents: [
        {
          effort: "low",
          handle: "lia",
          instructions: "",
          name: "Lia",
          role: "",
        },
      ],
      format: "popos-agents",
      skills: [],
      version: 1,
      ...more,
    })
  );

let data = "";
let file = "";
const said: string[] = [];

beforeEach(() => {
  data = mkdtempSync(path.join(tmpdir(), "ready-team-"));
  file = path.join(data, READY_TEAM_FILE);
  said.length = 0;
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    said.push(String(line));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(data, { force: true, recursive: true });
});

describe("the file where a team waits", () => {
  it("keeps one file, for this user alone, in place of the one before", () => {
    const team = readyTeamFile(data);
    expect(team.read()).toBeUndefined();
    // Left by a server that stopped while it wrote, and open to others.
    writeFileSync(`${file}.new`, "half", { mode: 0o644 });
    team.keep("Olá");
    team.keep("Olá, time");
    expect(team.read()).toStrictEqual({
      id: teamId("Olá, time"),
      text: "Olá, time",
    });
    expect(existsSync(`${file}.new`)).toBeFalsy();
    // Windows has no such mode: it answers with 666.
    expect((statSync(file).mode % 0o1000).toString(8)).toBe(
      process.platform === "win32" ? "666" : "600"
    );
    expect(said).toStrictEqual([]);
  });

  it("deletes only the one it was asked to", () => {
    const team = readyTeamFile(data);
    team.keep("one");
    team.forget(teamId("another"));
    expect(readFileSync(file, "utf-8")).toBe("one");
    team.forget(teamId("one"));
    expect(existsSync(file)).toBeFalsy();
    team.forget(teamId("one"));
    expect(said).toStrictEqual([]);
  });

  it("takes what it can't read for no file, and doesn't repeat what is in it", () => {
    const team = readyTeamFile(data);
    writeFileSync(
      file,
      Buffer.from([0x73, 0x65, 0x63, 0x72, 0x65, 0x74, 0xff])
    );
    expect(team.read()).toBeUndefined();
    expect(said).toStrictEqual([
      `[ready-team] cannot read ${file}: unreadable`,
    ]);
    writeFileSync(file, Buffer.alloc(AGENT_FILE_BYTES + 1, 0x61));
    expect(team.read()).toBeUndefined();
    rmSync(file);
    mkdirSync(file);
    expect(team.read()).toBeUndefined();
    expect(said).toHaveLength(1);
  });

  it("refuses bytes that are too many or no text", () => {
    expect(agentFileText(Buffer.from("ação"))).toBe("ação");
    expect(() => agentFileText(Buffer.from([0xff]))).toThrow(
      L("core.agentTransfer.notOne")
    );
    expect(() => agentFileText(Buffer.alloc(AGENT_FILE_BYTES + 1))).toThrow(
      L("shared.agentTransfer.tooLong")
    );
  });

  it("takes the file on the standard input only, never its name", async () => {
    await expect(givenTeam(["agents.json"])).rejects.toThrow(
      "on the standard input"
    );
  });

  it("reads all of the input as it comes, and stops at one too long", async () => {
    const real = Object.getOwnPropertyDescriptor(process, "stdin") ?? {};
    onTestFinished(() => {
      Object.defineProperty(process, "stdin", real);
    });
    const parts = ["a", "ç", "b"].map((letter) => letter.repeat(60_000));
    comes(parts);
    const given = await givenTeam([]);
    expect(agentFileText(given)).toBe(parts.join(""));
    comes(Array.from({ length: 9 }, () => "a".repeat(AGENT_FILE_BYTES / 4)));
    const long = await givenTeam([]);
    expect(long).toHaveLength((AGENT_FILE_BYTES / 4) * 5);
    expect(() => teamText(long)).toThrow(L("shared.agentTransfer.tooLong"));
  });

  it("says what is wrong without a name that is in the file", () => {
    expect(teamText(fileWith({ skills: [payroll] }))).toContain("payroll");
    expect(() => teamText(fileWith({ skills: [payroll, payroll] }))).toThrow(
      L("core.agentTransfer.sameSkill", { name: "(not shown)" })
    );
    expect(() => teamText(fileWith({ payroll: 1 }))).toThrow(
      L("core.agentTransfer.unknownPart", { part: "(not shown)" })
    );
  });
});

// new-client can't load the server's reader, so it has a first look of its own
// (ops/agents-file.ts). What the server takes it takes too, and it refuses for the
// same reason as the server.
describe("the first look of new-client", () => {
  const agent = {
    effort: "low",
    handle: "lia",
    instructions: "Answer",
    name: "Lia",
    role: "Helps",
  };
  const own = (more: object = {}): string =>
    JSON.stringify({
      agents: [agent],
      format: "popos-agents",
      skills: [],
      version: 1,
      ...more,
    });
  const tucano = (more: object = {}, block = "tucano-team"): string =>
    `# A team\n\n\`\`\`json ${block}\n${JSON.stringify({ agents: [agent], version: 1, ...more })}\n\`\`\`\n`;

  it.each([
    ["an agents file", own()],
    ["one with a team", own({ channels: [], routines: [], version: 2 })],
    ["one saved by Windows", `\uFEFF${own()}\r\n`],
    ["a team of Tucano", tucano()],
    ["a team of Tucano, saved by Windows", tucano().replaceAll("\n", "\r\n")],
    ["a team of Agent Desk", tucano({}, "agent-desk-team")],
  ])("takes %s, as the server does", (_, text) => {
    expect(why(readAgentFile, text)).toBe("");
    expect(why(checkAgentsText, text)).toBe("");
  });

  it.each([
    ["other text", "hello", "core.agentTransfer.notOne", "isn't an agents"],
    ["other JSON", "{}", "core.agentTransfer.notOne", "isn't an agents"],
    ["half of one", own().slice(0, -4), "core.agentTransfer.broken", "damaged"],
    [
      "half of Tucano's",
      tucano().slice(0, -6),
      "core.agentTransfer.broken",
      "damaged",
    ],
    [
      "no version",
      own({ version: "1" }),
      "core.agentTransfer.broken",
      "damaged",
    ],
    ["no list", own({ agents: {} }), "core.agentTransfer.broken", "damaged"],
    ["a newer one", own({ version: 3 }), "core.agentTransfer.newer", "newer"],
    [
      "a newer one of Tucano",
      tucano({ version: 2 }),
      "core.agentTransfer.newer",
      "newer",
    ],
    [
      "nobody in it",
      own({ agents: [] }),
      "core.agentTransfer.none",
      "no agents",
    ],
    [
      "nobody in Tucano's",
      tucano({ agents: [] }),
      "core.agentTransfer.none",
      "no agents",
    ],
    [
      "too much text",
      "a".repeat(AGENT_FILE.text + 1),
      "shared.agentTransfer.tooLong",
      "too much text",
    ],
  ])("refuses %s, as the server does", (_, text, server, first) => {
    expect(why(readAgentFile, text)).toBe(L(server));
    expect(why(checkAgentsText, text)).toContain(first);
  });
});
