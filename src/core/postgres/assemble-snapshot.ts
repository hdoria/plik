import type { Pool } from "pg";

import { guestOf } from "../../shared/arrival";
import { isPersonPictureContent } from "../../shared/person-picture";
import type { AgentAccess, Snapshot } from "../../shared/rpc";
import type { AgentReplies } from "./agent-replies";
import type { PostgresDocuments } from "./documents";
import { firstSetup } from "./first-setup";
import { inboxIn, withDocuments } from "./inbox";
import type { Opening } from "./opening";
import type { Carriers } from "./proposal-approval";
import type { ReadyTeams } from "./ready-team";
import { visibleRoutines } from "./routines";
import { skillLibrary } from "./skills";
import { transaction } from "./transaction";

interface Options {
  agentVoice: boolean;
  carriers: Carriers;
  display: (
    name: string | undefined,
    prefs: Record<string, unknown>,
    agents: AgentAccess
  ) => Snapshot;
  documents: Pick<PostgresDocuments, "waitingFor" | "datesFor">;
  readyTeams: Pick<ReadyTeams, "waits">;
  replies: Pick<AgentReplies, "arrival" | "service">;
}

interface Appearance {
  paused: boolean | null;
  picture: string | null;
  prefs: Record<string, unknown> | null;
}

// One reader for these three lists. Finish the transaction before asking the
// document store for its own view, including on the single embedded session.
async function listsFor(pool: Pool, id: string, options: Options) {
  const lists = await transaction(
    pool,
    async (c) => {
      const library = await skillLibrary(c, id);
      const routines = await visibleRoutines(c, library.person);
      const pending = await inboxIn(
        c,
        library.person,
        Date.now(),
        options.carriers
      );
      return { skills: library.skills, routines, pending };
    },
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '60s'"
  );
  const inbox = await withDocuments(lists.pending, options.documents);
  return { skills: lists.skills, routines: lists.routines, inbox };
}

// The page still has to check that it kept access throughout the read before
// sending any of the result. Each retry starts from a fresh chat opening.
export async function assembleSnapshot(
  pool: Pool,
  opening: Opening,
  options: Options
): Promise<Snapshot> {
  const id = opening.you;
  const query = {
    query_timeout: 60_000,
    text: "SELECT prefs, (SELECT picture FROM workspace_picture) AS picture, (SELECT paused_at IS NOT NULL FROM agent_pause) AS paused FROM people WHERE id = $1",
    values: [id],
  };
  const {
    rows: [appearance],
  } = await pool.query<Appearance>(query);
  const prefs = appearance?.prefs ?? {};
  const service = opening.agentService ?? options.replies.service();
  const me = opening.people.find((person) => person.id === id);
  const snap = options.display(me?.name, prefs, {
    service,
    manage: opening.managesAgents,
  });
  if (isPersonPictureContent(appearance?.picture)) {
    snap.settings.workspacePicture = appearance.picture;
  }
  if (appearance?.paused === true) {
    snap.settings.paused = true;
  }
  if (snap.postgres && me?.role === "owner") {
    const team = await options.readyTeams.waits(id);
    if (team) {
      snap.postgres.readyTeam = true;
    }
    const setup = await firstSetup(pool, id, service === "available", team);
    if (setup) {
      snap.postgres.firstSetup = setup;
    }
  }
  if (snap.postgres && options.agentVoice) {
    snap.postgres.agentVoice = true;
  }
  if (snap.postgres && guestOf(prefs) !== null) {
    const received = await options.replies.arrival(id);
    if (received) {
      snap.postgres.arrival = received;
    }
  }
  return Object.assign(snap, await listsFor(pool, id, options));
}
