// Agents and their skills, out of an installation in a file and into another
// (docs/agent-transfer.md). Both take managing agents. What comes in is as if
// someone had typed it here: the agents in test, answering through this
// installation's default AI, with no wiki, folder, connection or channel, and
// their skills for them alone. Their routines and channels go and come only for
// whoever asks for them (agent-transfer-team.ts).
import { createHash, randomUUID } from "node:crypto";

import { and, arrayOverlaps, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import {
  AGENT_FILE,
  AGENT_FILE_CHANGED,
  AGENT_FILE_LEFT,
} from "../../shared/agent-transfer";
import type {
  AgentFileExport,
  AgentFileImport,
  AgentFileLeft,
  AgentFilePreview,
} from "../../shared/agent-transfer";
import { AGENT_LIMITS, refuseAgent } from "../../shared/agents";
import { L } from "../../shared/lang";
import { CHANNEL_MENTIONS } from "../../shared/mention-text";
import type { Person } from "../../shared/types";
import { isAdmin } from "../policy-people";
import { permissionsIn, shareAdministration } from "./administration";
import { activeAgents } from "./agent-rows";
import { findingsIn } from "./agent-transfer-findings";
import {
  readAgentFile,
  tooMany,
  writeAgentFile,
} from "./agent-transfer-format";
import type { AgentsRead, FileAgent, FileSkill } from "./agent-transfer-format";
import { isOpenClaw, readOpenClaw } from "./agent-transfer-openclaw";
import {
  bringTeam,
  NO_TEAM,
  plannedTeam,
  shownTeam,
  teamLeftOf,
  teamOf,
} from "./agent-transfer-team";
import type { AgentTeam } from "./agent-transfer-team";
import { presentPerson } from "./agents";
import type { PostgresAgents } from "./agents";
import { CHANNEL_NAMES_LOCK } from "./channels";
import type { ChatDelivery } from "./chat";
import { drizzleOn } from "./drizzle";
import { beginFirstSetup } from "./first-setup";
import { madeBefore, recordMade } from "./made-once";
import type { MadeRequest } from "./made-once";
import { agentNameKey, looksLikePerson, NAME_LOCK } from "./person-names";
import { Refusal } from "./refusal";
import { agents, people } from "./schema";
import { SKILLS_LOCK } from "./skills";
import { skills } from "./skills-schema";
import { transaction } from "./transaction";

const READ = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";
const HANDLE_CHARS = 32;
const SKILL_CHARS = 40;

type Entering<T> = T & { was?: string };
interface Plan {
  agents: Entering<FileAgent>[];
  left: AgentFileLeft[];
  skills: Entering<FileSkill>[];
  team: AgentTeam;
}

// `whole`: whoever asks shows the routines and the channels, so they may come.
// `settled`: this is the import, which holds the locks, and not a preview.
interface Asking {
  settled: boolean;
  whole: boolean;
}

// What whoever imports saw of the file before they said yes. `plan`: their
// preview's, or none when their page or app is from before it. "all": the owner,
// who may bring all of any file, so that nothing could have been left out
// (ready-team.ts).
type Seen = "all" | { plan?: string };

// Whether the file takes the channels and the routines.
interface Along {
  channels: boolean;
  routines: boolean;
}
const NEITHER: Along = { channels: false, routines: false };

// What is told once an import committed: the conversations it made, each through
// its own queue, that this person has other routines, and that skills changed.
interface AgentTransferNews {
  announce: (out: ChatDelivery[], conversationId: string) => void;
  routinesChanged: (personId: string) => void;
  skillsChanged: () => void;
}

// What came in, told only after the commit. `brought`: for whoever asked.
export interface Entered {
  brought: AgentFileImport;
  // The conversations it made, by theirs.
  places: Awaited<ReturnType<typeof bringTeam>>["out"];
  made: string[];
  out: ChatDelivery[];
}

const readAny = (text: string): AgentsRead =>
  isOpenClaw(text) ? readOpenClaw(text) : readAgentFile(text);

// Before anything writes the person's own row, as whoever makes a channel takes
// it: the two in another order would wait for each other.
const lockNames = async (c: PoolClient): Promise<void> => {
  for (const lock of [NAME_LOCK, SKILLS_LOCK, CHANNEL_NAMES_LOCK]) {
    // oxlint-disable-next-line no-await-in-loop -- a transaction runs one query at a time
    await c.query("SELECT pg_advisory_xact_lock($1)", [lock]);
  }
};

async function manager(c: PoolClient, actorId: string): Promise<Person> {
  const actor = (await presentPerson(c, actorId)) ?? refuseAgent("not-allowed");
  const held = await permissionsIn(c, actor.id);
  return held.includes("manage_agents") ? actor : refuseAgent("not-allowed");
}

const peopleNames = async (c: PoolClient): Promise<string[]> => {
  const rows = await drizzleOn(c).select({ name: people.name }).from(people);
  return rows.map(({ name }) => name);
};

// `text` as it is on the first try, and then with a number after it, within
// `most`.
const numbered = (
  text: string,
  n: number,
  separator: string,
  most: number
): string => {
  if (n === 1) {
    return text;
  }
  const end = `${separator}${n}`;
  return `${text.slice(0, most - end.length).replace(/[\p{Cs}\s_-]+$/u, "")}${end}`;
};

// The first of "Ana", "Ana 2", "Ana 3" that `free` takes. There is one: what is
// taken here ends.
const firstFree = <T>(
  make: (n: number) => T,
  free: (made: T) => boolean
): T => {
  let n = 1;
  let made = make(n);
  while (!free(made)) {
    n += 1;
    made = make(n);
  }
  return made;
};

// The file as it would come in now. Under the locks on the names of agents,
// skills and channels what it says holds until the commit; without them it is what
// a preview can tell.
async function planned(
  c: PoolClient,
  actor: Person,
  file: AgentsRead,
  { settled, whole }: Asking
): Promise<Plan> {
  const db = drizzleOn(c);
  const names = await peopleNames(c);
  const here = await db
    .select({
      archived: agents.archivedAt,
      handle: agents.handle,
      name: agents.name,
    })
    .from(agents)
    .where(isNull(agents.deletedAt));
  const active = here.filter(({ archived }) => archived === null).length;
  if (active + file.agents.length > AGENT_LIMITS.agents) {
    refuseAgent("limit");
  }
  const handles = new Set([
    ...CHANNEL_MENTIONS,
    ...here.map(({ handle }) => handle),
  ]);
  const keys = new Set(here.map(({ name }) => agentNameKey(name)));
  const entering = file.agents.map((agent) => {
    const made = firstFree(
      (n) => ({
        handle: numbered(agent.handle, n, "-", HANDLE_CHARS),
        name: numbered(agent.name, n, " ", AGENT_LIMITS.name),
      }),
      (as) =>
        !handles.has(as.handle) &&
        !keys.has(agentNameKey(as.name)) &&
        !names.some((person) => looksLikePerson(person, as))
    );
    handles.add(made.handle);
    keys.add(agentNameKey(made.name));
    return {
      ...agent,
      ...made,
      ...(made.name === agent.name ? {} : { was: agent.name }),
    };
  });
  const team = whole ? await plannedTeam(c, actor, file, settled) : NO_TEAM;
  const left = file.left.filter(
    (what) => !whole || (what !== "routines" && what !== "channels")
  );
  // Only an owner or an admin adds to the library (skills.ts).
  if (!isAdmin(actor) && file.skills.length > 0) {
    return {
      agents: entering,
      left: AGENT_FILE_LEFT.filter(
        (what) => what === "skills" || left.includes(what)
      ),
      skills: [],
      team,
    };
  }
  const library = await db
    .select({ name: skills.name })
    .from(skills)
    .where(eq(skills.state, "active"));
  const taken = new Set(library.map(({ name }) => name));
  const recipes = file.skills.map((skill) => {
    const name = firstFree(
      (n) => numbered(skill.name, n, "-", SKILL_CHARS),
      (as) => !taken.has(as)
    );
    taken.add(name);
    return {
      ...skill,
      name,
      ...(name === skill.name ? {} : { was: skill.name }),
    };
  });
  return { agents: entering, left, skills: recipes, team };
}

// With the name the file gives it.
const inFile = <T extends { name: string; was?: string }>({
  name,
  was,
  ...item
}: T) => ({ ...item, name: was ?? name });

// What a plan goes by: all that it brings, word for word as the file has it. The
// names are the file's and not the ones they get here. Those are settled only at
// the import, and until then a preview can't tell every one (takenNames in
// agent-transfer-team.ts).
const planMark = ({ agents: entering, skills: recipes, team }: Plan): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        entering.map((agent) => ({ ...inFile(agent), handle: agent.key })),
        recipes.map(inFile),
        team.channels.map(inFile),
        team.routines,
      ])
    )
    .digest("hex");

// Whoever imports may have been given a permission, or lost one, since the preview.
// So what comes in is what they saw, or nothing. With no word of what that was, only
// agents come in: they are all that a preview shows to anyone who may ask for it.
function checkSeen(plan: Plan, seen: Seen): void {
  if (seen === "all" || seen.plan === planMark(plan)) {
    return;
  }
  const { channels, routines } = plan.team;
  if (seen.plan !== undefined) {
    throw new Refusal(L("core.agentTransfer.changed"), AGENT_FILE_CHANGED);
  }
  if (plan.skills.length + channels.length + routines.length > 0) {
    throw new Refusal(L("core.agentTransfer.unmarked"), AGENT_FILE_CHANGED);
  }
}

// Someone who sees only the agents picked for them has these too. An
// administrator's selection waits, with no effect, for the day they are a member
// again (setBaseRole in administration.ts), so it gets them as well: the change
// of role doesn't take from them what they brought in. effective_access shows
// them, still in test, only while the person manages agents. A list that isn't
// one counts as empty: nothing in it was ever given.
async function grant(
  c: PoolClient,
  personId: string,
  agentIds: readonly string[]
): Promise<void> {
  await c.query(
    `UPDATE people SET access = jsonb_set(access, '{agents}', (CASE WHEN jsonb_typeof(access->'agents') = 'array' THEN access->'agents' ELSE '[]'::jsonb END) || to_jsonb($2::text[]))
      WHERE id = $1 AND access->>'mode' = 'picked'`,
    [personId, agentIds]
  );
}

// What an earlier import made, as it is now: the agents that are still here, by
// their names of today, and how many of its skills, channels and routines are.
async function importedBefore(
  c: PoolClient,
  made: readonly string[]
): Promise<AgentFileImport> {
  const db = drizzleOn(c);
  const rows = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(and(inArray(agents.id, [...made]), isNull(agents.deletedAt)));
  const names = new Map(rows.map(({ id, name }) => [id, name]));
  const found = made.flatMap((id) => {
    const name = names.get(id);
    return name === undefined ? [] : [{ id, name }];
  });
  const recipes = await db.$count(skills, inArray(skills.id, [...made]));
  return { agents: found, ...(await teamLeftOf(c, made)), skills: recipes };
}

export class AgentTransfer {
  private readonly agents: Pick<PostgresAgents, "add" | "announce">;
  private readonly news: AgentTransferNews;
  private readonly pool: Pool;

  constructor(
    pool: Pool,
    store: Pick<PostgresAgents, "add" | "announce">,
    news: AgentTransferNews
  ) {
    this.pool = pool;
    this.agents = store;
    this.news = news;
  }

  // The file, and what to look at in it before it goes anywhere. An agent this
  // person doesn't see is not one they can name. `also`: the routines and the
  // channels of these agents that this person sees.
  async export(
    actorId: string,
    ids: readonly string[],
    also: Along = NEITHER
  ): Promise<AgentFileExport> {
    const asked = new Set(ids);
    const asksTeam = also.channels || also.routines;
    return await transaction(
      this.pool,
      async (c) => {
        const actor = await manager(c, actorId);
        const all = await activeAgents(c);
        const going = all.filter(
          ({ id }) => asked.has(id) && seesAgent(actor, [], id)
        );
        if (going.length === 0 || going.length !== asked.size) {
          refuseAgent("not-found");
        }
        const theirs = await drizzleOn(c)
          .select()
          .from(skills)
          .where(
            and(
              eq(skills.state, "active"),
              or(
                sql`cardinality(${skills.agents}) = 0`,
                arrayOverlaps(skills.agents, [...asked])
              )
            )
          )
          .orderBy(skills.name)
          .limit(AGENT_FILE.skills + 1);
        if (
          going.length > AGENT_FILE.agents ||
          theirs.length > AGENT_FILE.skills
        ) {
          tooMany();
        }
        const team = asksTeam ? await teamOf(c, actor, going, also) : NO_TEAM;
        const text = writeAgentFile(going, theirs, team);
        const { findings, more } = findingsIn(
          [
            ...going.map((agent) => ({
              text: `${agent.role ?? ""}\n${agent.instructions}`,
              where: agent.name,
            })),
            ...theirs.map((skill) => ({
              text: `${skill.description}\n${skill.body}`,
              where: skill.name,
            })),
            ...team.channels.map((channel) => ({
              // A #name has hyphens where a person's name has spaces.
              text: `${channel.key.replaceAll(/[-_]/gu, " ")}\n${channel.label}\n${channel.topic}`,
              where: `#${channel.key}`,
            })),
            ...team.routines.map((routine) => ({
              text: `${routine.name}\n${routine.prompt}`,
              where: routine.name,
            })),
          ],
          await peopleNames(c)
        );
        return {
          agents: going.map(({ name }) => name),
          findings,
          more,
          skills: theirs.map(({ name }) => name),
          text,
          ...(asksTeam
            ? shownTeam(
                team,
                new Map(going.map(({ handle, name }) => [handle, name]))
              )
            : {}),
        };
      },
      READ
    );
  }

  // What an import would make, all of it, and what it would leave. It keeps
  // nothing.
  async preview(
    actorId: string,
    text: string,
    whole = false
  ): Promise<AgentFilePreview> {
    return await transaction(
      this.pool,
      async (c) => {
        const actor = await manager(c, actorId);
        const file = readAny(text);
        const plan = await planned(c, actor, file, { settled: false, whole });
        // Of a skill that can't come in, what it goes without is no news.
        const out = file.out?.filter(
          ({ what }) => what !== "skill-parts" || plan.skills.length > 0
        );
        return {
          agents: plan.agents.map((agent) => ({
            effort: agent.effort,
            handle: agent.handle,
            instructions: agent.instructions,
            look: agent.look,
            name: agent.name,
            role: agent.role,
            skills: plan.skills
              .filter((skill) => skill.agents.includes(agent.key))
              .map(({ name }) => name),
            ...(agent.was === undefined ? {} : { was: agent.was }),
          })),
          ...(file.from === undefined ? {} : { from: file.from }),
          left: plan.left,
          plan: planMark(plan),
          once: true,
          ...(out === undefined ? {} : { out }),
          skills: plan.skills.map((skill) => ({
            body: skill.body,
            description: skill.description,
            name: skill.name,
            ...(skill.was === undefined ? {} : { was: skill.was }),
          })),
          ...(whole
            ? shownTeam(
                plan.team,
                new Map(plan.agents.map(({ key, name }) => [key, name]))
              )
            : {}),
        };
      },
      READ
    );
  }

  // All of it or nothing. The page showed a preview, and the file comes again: it
  // is read and checked as if no one had seen it, and only what that preview showed
  // comes in, by its `plan`. With a `clientId`, one asked again answers with what
  // the first made (made-once.ts), and tells no one.
  // `whole`: the page showed the routines and the channels, so they come too.
  // `first`: the owner's first agents, on their first setup (first-setup.ts). With
  // one already here, from another page of theirs, it answers with that one.
  async import(
    actorId: string,
    text: string,
    {
      clientId,
      first = false,
      plan,
      whole = false,
    }: {
      clientId?: string;
      first?: boolean;
      plan?: string;
      whole?: boolean;
    } = {},
    now = Date.now()
  ): Promise<AgentFileImport> {
    const { brought, entered } = await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      const actor = await manager(c, actorId);
      const request: MadeRequest | undefined =
        clientId === undefined
          ? undefined
          : { clientId, method: "importAgentFile", personId: actor.id };
      // The same file without its routines is another request.
      const asked = whole ? `whole\n${text}` : text;
      const before = request && (await madeBefore(c, request, asked, now));
      // One that made nothing found an agent here (`first`, below), and looks again.
      if (before !== undefined && !(first && before.length === 0)) {
        return { brought: await importedBefore(c, before) };
      }
      if (first) {
        await lockNames(c);
        const { agentId } =
          (await beginFirstSetup(c, actor.id)) ?? refuseAgent("not-allowed");
        if (agentId !== undefined) {
          return {
            brought: {
              ...(await importedBefore(c, [agentId])),
              before: true as const,
            },
          };
        }
      }
      const seen = plan === undefined ? {} : { plan };
      const came = await this.enter(c, actor.id, text, { seen, whole }, now);
      if (request !== undefined) {
        await recordMade(c, request, came.made);
      }
      return { brought: came.brought, entered: came };
    });
    if (entered !== undefined) {
      this.told(actorId, entered);
    }
    return brought;
  }

  // The file comes in, in the transaction of whoever calls, which holds
  // shareAdministration and says what came (told) once it commits.
  async enter(
    c: PoolClient,
    actorId: string,
    text: string,
    { seen, whole }: { seen: Seen; whole: boolean },
    now: number
  ): Promise<Entered> {
    const actor = await manager(c, actorId);
    const file = readAny(text);
    await lockNames(c);
    const plan = await planned(c, actor, file, { settled: true, whole });
    checkSeen(plan, seen);
    const ids = new Map(plan.agents.map(({ key }) => [key, randomUUID()]));
    // Before the news of each, which goes to whoever sees it then.
    await grant(c, actor.id, [...ids.values()]);
    const out: ChatDelivery[] = [];
    for (const [i, agent] of plan.agents.entries()) {
      const { effort, handle, instructions, key, look, name, role } = agent;
      // oxlint-disable-next-line no-await-in-loop -- a transaction runs one query at a time
      const added = await this.agents.add(
        c,
        actor.id,
        {
          effort,
          handle,
          id: ids.get(key) ?? refuseAgent("invalid"),
          instructions,
          look,
          name,
          role,
          testing: true,
          wiki: "none",
        },
        // One after the other: agents are listed by age, and these in the order
        // of the file.
        now + i
      );
      out.push(...added.out);
    }
    const recipes = plan.skills.map(
      ({ body, description, name, ...skill }) => ({
        // Never none, which would be every agent here: the file has one at least
        // for each, and each came in.
        agents: skill.agents.map(
          (key) => ids.get(key) ?? refuseAgent("invalid")
        ),
        body,
        createdAt: now,
        description,
        id: randomUUID(),
        name,
        state: "active" as const,
        updatedAt: now,
      })
    );
    if (recipes.length > 0) {
      await drizzleOn(c).insert(skills).values(recipes);
    }
    const added = plan.agents.map(({ key, name }) => ({
      id: ids.get(key) ?? "",
      key,
      name,
    }));
    const team = await bringTeam(
      c,
      actor.id,
      plan.team,
      new Map(added.map(({ id, key, name }) => [key, { id, name }])),
      now
    );
    return {
      brought: {
        agents: added.map(({ id, name }) => ({ id, name })),
        channels: team.channels.length,
        routines: team.routines.length,
        skills: recipes.length,
      },
      made: [
        ...ids.values(),
        ...recipes.map(({ id }) => id),
        ...team.channels,
        ...team.routines,
      ],
      out,
      places: team.out,
    };
  }

  // What came in, to every page it is news to.
  told(actorId: string, { brought, out, places }: Entered): void {
    this.agents.announce(out);
    for (const { events, id } of places) {
      this.news.announce(events, id);
    }
    if (brought.skills > 0) {
      this.news.skillsChanged();
    }
    if (places.length > 0) {
      this.news.routinesChanged(actorId);
    }
  }
}
