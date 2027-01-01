// The team that came with the installation: an agents file that whoever installed
// it left for its owner (docs/first-setup.md). It is a file in the server's data
// directory (src/server/ready-team-file.ts), and nothing in it comes in by itself.
// The owner sees all of it, and brings it in or turns it down, once. That choice is
// written with their preferences, with the file's digest, in the transaction that
// brings the agents: a file that a stopped server had no time to delete is known by
// it, and never offered again. NAME_LOCK, which every new agent takes, keeps apart
// the pages that choose at once and the operator who leaves another file meanwhile.
import { createHash } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import type { AgentFileImport } from "../../shared/agent-transfer";
import { refuseAgent } from "../../shared/agents";
import { L } from "../../shared/lang";
import { shareAdministration } from "./administration";
import type { AgentTransfer } from "./agent-transfer";
import { readAgentFile } from "./agent-transfer-format";
import { chooseReadyTeam, everHadAgent, readyTeamChoice } from "./first-setup";
import { NAME_LOCK } from "./person-names";
import { Refusal } from "./refusal";
import { transaction } from "./transaction";

export interface KeptTeam {
  id: string;
  text: string;
}

export interface TeamFile {
  // Deletes it, if it is still that one.
  forget: (id: string) => void;
  keep: (text: string) => void;
  read: () => KeptTeam | undefined;
}

export const teamId = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

const READ = "BEGIN READ ONLY";

const lockNames = async (c: PoolClient): Promise<void> => {
  await c.query("SELECT pg_advisory_xact_lock($1)", [NAME_LOCK]);
};

export type TeamKept =
  | { agents: number; channels: number; routines: number; skills: number }
  // Not kept: there is or there was an agent here.
  | "had-agent"
  // Not kept: the owner turned this same file down.
  | "turned-down";

// Leaves the file for the owner, in place of one still waiting. A Refusal says
// what is wrong with it.
export const keepReadyTeam = async (
  pool: Pool,
  file: Pick<TeamFile, "keep">,
  text: string
): Promise<TeamKept> => {
  const read = readAgentFile(text);
  return await transaction(pool, async (c): Promise<TeamKept> => {
    await lockNames(c);
    if (await everHadAgent(c)) {
      return "had-agent";
    }
    const owner = await readyTeamChoice(c);
    if (owner?.chose === teamId(text)) {
      return "turned-down";
    }
    file.keep(text);
    return {
      agents: read.agents.length,
      channels: read.channels.length,
      routines: read.routines.length,
      skills: read.skills.length,
    };
  });
};

export class ReadyTeams {
  // Told once the owner chose, for their other pages.
  private readonly chosen: (ownerId: string) => void;
  private readonly file: TeamFile;
  private readonly pool: Pool;
  private readonly transfer: Pick<AgentTransfer, "enter" | "told">;

  constructor(
    pool: Pool,
    file: TeamFile,
    transfer: Pick<AgentTransfer, "enter" | "told">,
    chosen: (ownerId: string) => void
  ) {
    this.pool = pool;
    this.file = file;
    this.transfer = transfer;
    this.chosen = chosen;
  }

  // Whether one waits for this person: never for anyone but the owner.
  async waits(personId: string): Promise<boolean> {
    const kept = this.file.read();
    if (kept === undefined) {
      return false;
    }
    const owner = await this.owner(personId);
    return owner !== undefined && (await this.undecided(kept, owner.chose));
  }

  // The one that waits, for its owner to see.
  async waiting(personId: string): Promise<KeptTeam | null> {
    const owner = (await this.owner(personId)) ?? refuseAgent("not-allowed");
    const kept = this.file.read();
    return kept !== undefined && (await this.undecided(kept, owner.chose))
      ? kept
      : null;
  }

  // All of it or nothing, as any import, in the owner's name. Null: another page
  // of theirs chose first, or this is that same request again.
  async bring(
    personId: string,
    id: string,
    now = Date.now()
  ): Promise<AgentFileImport | null> {
    const entered = await this.choose(
      personId,
      id,
      async (c, { text }) =>
        await this.transfer.enter(
          c,
          personId,
          text,
          { seen: "all", whole: true },
          now
        )
    );
    if (entered === null) {
      return null;
    }
    this.transfer.told(personId, entered);
    return entered.brought;
  }

  async turnDown(personId: string, id: string): Promise<void> {
    await this.choose(personId, id, async () => await Promise.resolve(true));
  }

  private async choose<T>(
    personId: string,
    id: string,
    then: (c: PoolClient, kept: KeptTeam) => Promise<T>
  ): Promise<T | null> {
    const done = await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      await lockNames(c);
      const owner =
        (await readyTeamChoice(c, personId)) ?? refuseAgent("not-allowed");
      // Read under the lock: whoever chose before has committed.
      const kept = this.file.read();
      if (kept === undefined || kept.id === owner.chose) {
        return null;
      }
      if (kept.id !== id) {
        throw new Refusal(L("core.readyTeam.changed"));
      }
      const first = !(await everHadAgent(c));
      const made = await then(c, kept);
      await chooseReadyTeam(c, personId, id, first);
      return { made };
    });
    // After the commit. One that fails here is known by the owner's choice.
    await this.forget(id);
    if (done === null) {
      return null;
    }
    this.chosen(personId);
    return done.made;
  }

  // Under the lock, so it never deletes one that the operator is leaving now.
  private async forget(id: string): Promise<void> {
    await transaction(this.pool, async (c) => {
      await lockNames(c);
      this.file.forget(id);
    });
  }

  private async owner(
    personId: string
  ): Promise<{ chose?: string } | undefined> {
    return await transaction(
      this.pool,
      async (c) => await readyTeamChoice(c, personId),
      READ
    );
  }

  private async undecided(
    kept: KeptTeam,
    chose: string | undefined
  ): Promise<boolean> {
    if (kept.id !== chose) {
      return true;
    }
    await this.forget(kept.id);
    return false;
  }
}
