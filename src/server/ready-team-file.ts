// Where the team that came with the installation waits for the owner: a file in the
// data directory, and `server.js agents`, the command that leaves it there
// (src/core/postgres/ready-team.ts has the rules). Its text is instructions someone
// wrote for their company: it comes on the standard input and is never printed.
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { Pool } from "pg";

import {
  NamingRefusal,
  readAgentFile,
} from "../core/postgres/agent-transfer-format";
import { keepReadyTeam, teamId } from "../core/postgres/ready-team";
import type { KeptTeam, TeamFile } from "../core/postgres/ready-team";
import { AGENT_FILE } from "../shared/agent-transfer";
import { L } from "../shared/lang";

export const READY_TEAM_FILE = "ready-team.txt";

// A character takes four bytes at most: with more than this, the file is too long
// whatever it says.
export const AGENT_FILE_BYTES = AGENT_FILE.text * 4;

export const agentFileText = (bytes: Uint8Array): string => {
  if (bytes.length > AGENT_FILE_BYTES) {
    throw new Error(L("shared.agentTransfer.tooLong"));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Not text, which every agents file is.
    throw new Error(L("core.agentTransfer.notOne"));
  }
};

const codeOf = (error: unknown): string => {
  const code =
    error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : "unreadable";
};

export function readyTeamFile(dataDir: string): TeamFile {
  const file = path.join(dataDir, READY_TEAM_FILE);
  // Never what the file says, which an error's words could quote.
  const failed = (what: string, error: unknown): void => {
    // oxlint-disable-next-line no-console -- the server's log is its output
    console.error(`[ready-team] cannot ${what} ${file}: ${codeOf(error)}`);
  };
  const read = (): KeptTeam | undefined => {
    let kept: KeptTeam | undefined;
    try {
      const found = statSync(file, { throwIfNoEntry: false });
      if (found?.isFile() === true && found.size <= AGENT_FILE_BYTES) {
        const text = agentFileText(readFileSync(file));
        kept = { id: teamId(text), text };
      }
    } catch (error) {
      failed("read", error);
    }
    return kept;
  };
  return {
    forget: (id) => {
      try {
        if (read()?.id === id) {
          rmSync(file, { force: true });
        }
      } catch (error) {
        failed("delete", error);
      }
    },
    keep: (text) => {
      // Beside it and renamed, so a server that stops midway leaves the one before
      // or this one, whole.
      const beside = `${file}.new`;
      rmSync(beside, { force: true });
      try {
        const handle = openSync(beside, "wx", 0o600);
        try {
          writeFileSync(handle, text);
          fsyncSync(handle);
        } finally {
          closeSync(handle);
        }
        renameSync(beside, file);
      } catch (error) {
        rmSync(beside, { force: true });
        throw error;
      }
    },
    read,
  };
}

// What `server.js agents` was given. Read as it comes: a pipe holds less than a
// file may have, and one read all at once fails where the pipe is empty for a while.
export async function givenTeam(asked: readonly string[]): Promise<Buffer> {
  if (asked.length > 0 || process.stdin.isTTY) {
    throw new Error(
      "Give the file on the standard input: node out/main/server.js agents < agents.json"
    );
  }
  const parts: Buffer[] = [];
  let bytes = 0;
  const input: AsyncIterable<Buffer> = process.stdin;
  for await (const part of input) {
    parts.push(part);
    bytes += part.length;
    if (bytes > AGENT_FILE_BYTES) {
      break;
    }
  }
  return Buffer.concat(parts);
}

// Its text, checked before anything opens the database. What is wrong is said
// without a name that is in it: this goes to whoever installs, and to their log.
export function teamText(given: Uint8Array): string {
  const text = agentFileText(given);
  try {
    readAgentFile(text);
  } catch (error) {
    throw error instanceof NamingRefusal ? new Error(error.unnamed) : error;
  }
  return text;
}

const counted = (n: number, one: string): string =>
  `${n} ${one}${n === 1 ? "" : "s"}`;

// Leaves it for the owner and says how that went, for whoever ran the command.
export async function leaveTeam(
  pool: Pool,
  dataDir: string,
  text: string
): Promise<string> {
  const kept = await keepReadyTeam(pool, readyTeamFile(dataDir), text);
  if (kept === "had-agent") {
    return "The agents file was not kept: this installation has an agent, or had one. Its owner can import the file from New agent.";
  }
  if (kept === "turned-down") {
    return "The agents file was not kept: the owner turned this same file down.";
  }
  const parts = [
    counted(kept.agents, "agent"),
    counted(kept.skills, "skill"),
    counted(kept.channels, "channel"),
    counted(kept.routines, "routine"),
  ];
  return `The agents file waits for the owner: ${parts.join(", ")}. They see all of it on their first entry, and nothing comes in before they confirm.`;
}
