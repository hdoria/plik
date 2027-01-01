// "For you", a person's day (docs/postgres-notices.md, "O dia"): what the server answers, from an installation with
// two teams, requests, routines, cards and decisions of its own. Most of it starts a real PostgreSQL server, so it runs
// only with POSTGRES_PROOF=1. No AI service is involved.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { dayWork, midnight } from "../src/core/postgres/day-work";
import { Refusal } from "../src/core/postgres/refusal";
import { PostgresTeamBoards } from "../src/core/postgres/team-board";
import { PostgresTeams } from "../src/core/postgres/teams";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveDayWork } from "../src/server/postgres-day-work";
import { DAY_ROWS } from "../src/shared/day-work";
import type { DayPart, DayRequest, DayWork } from "../src/shared/day-work";
import { setLang } from "../src/shared/lang";
import { FIRST_INVITE, seedOpening } from "./helpers/postgres-opening-fixture";
import type { Who } from "./helpers/postgres-opening-fixture";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  loadProof,
  prepareProof,
  startInstallation,
} from "./helpers/postgres-proof";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// The afternoon of a Wednesday, in every zone below.
const NOW = Date.UTC(2026, 6, 8, 17);
const zoned = process.env.TZ;

const inZone = (zone: string): void => {
  process.env.TZ = zone;
};
afterEach(() => {
  if (zoned === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = zoned;
  }
});

const hours = (at: number): number => (midnight(at, 1) - midnight(at)) / HOUR;

describe("the day of the installation's clock", () => {
  it("starts at its midnight, and is an hour short or long when the clock changes", () => {
    inZone("America/Sao_Paulo");
    expect(midnight(NOW)).toBe(Date.UTC(2026, 6, 8, 3));
    expect(midnight(Date.UTC(2026, 6, 8, 2, 59))).toBe(Date.UTC(2026, 6, 7, 3));
    expect(midnight(Date.UTC(2026, 6, 8, 3))).toBe(Date.UTC(2026, 6, 8, 3));
    inZone("Europe/Berlin");
    expect(hours(Date.UTC(2026, 2, 29, 12))).toBe(23);
    expect(hours(Date.UTC(2026, 9, 25, 12))).toBe(25);
    expect(hours(NOW)).toBe(24);
  });
});

interface Work {
  agent?: string;
  // The agent's message, when it left one.
  answer?: string;
  // When it was asked for.
  at?: number;
  ended?: number;
  id: string;
  parent?: string;
  picked?: "auto" | "choosing" | "lead";
  // The message that asked, when it isn't its own.
  request?: string;
  // Whose routine asked, by its id.
  routine?: string;
  stages?: { at: number; stage: string }[];
  status?: "cancelled" | "done" | "failed" | "pending" | "refused" | "running";
  text?: string;
  thread?: string;
  where?: string;
  who?: Who;
}

const ids = (group: { items: { id: string }[] }): string[] =>
  group.items.map(({ id }) => id);
const titles = (group: { items: { title: string }[] }): string[] =>
  group.items.map(({ title }) => title);
const times = async (
  count: number,
  make: (i: number) => Promise<unknown>
): Promise<void> => {
  await Promise.all(
    Array.from({ length: count }, async (_, i) => await make(i))
  );
};
const nothing = (day: DayWork): void => {
  expect(day).toStrictEqual({
    cards: { items: [] },
    earlier: { items: [] },
    refreshInMs: day.refreshInMs,
    today: { items: [] },
    underway: { items: [] },
  });
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a person's day on PostgreSQL",
  () => {
    let root = "";
    let admin: Pool;
    let app: Pool;
    let teams: PostgresTeams;
    let boards: PostgresTeamBoards;
    const failed = vi.fn<(part: DayPart, error: unknown) => void>();

    // What was asked, by a person or a routine.
    const written = async (work: Work, at: number): Promise<void> => {
      const { id, request = id, routine: by, text = id, thread } = work;
      const { where = "general", who = "member" } = work;
      const run = { late: false, name: text, scheduledAt: at };
      await admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id, routine_run)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        by === undefined
          ? [request, where, "person", who, text, at, thread, null]
          : [request, where, "routine", by, text, at, thread, run]
      );
    };
    // What the agent said to it, in its thread.
    const answered = async (
      { agent = "scribe", answer, id, request = id, thread, where }: Work,
      at: number
    ): Promise<string | null> => {
      if (answer === undefined) {
        return null;
      }
      await admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
         VALUES ($1, $2, 'agent', $3, $4, $5, $6)`,
        [
          `${id}-answer`,
          where ?? "general",
          agent,
          answer,
          at,
          thread ?? request,
        ]
      );
      return `${id}-answer`;
    };
    const asked = async (work: Work): Promise<void> => {
      const { agent = "scribe", at = NOW - HOUR, id, request = id } = work;
      const { status = "done", where = "general", who = "member" } = work;
      const open = status === "pending" || status === "running";
      const ended = open ? null : (work.ended ?? at + MINUTE);
      await written(work, at);
      const answer = await answered(work, ended ?? at);
      await admin.query(
        `INSERT INTO agent_replies (id, agent_id, conversation_id, request_id, requested_by, thread_id, status, reason, answer_id, parent_reply_id, picked, work_stages, created_at, started_at, finished_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, CASE $7 WHEN 'failed' THEN 'timeout' WHEN 'refused' THEN 'revoked' END, $8, 'reply-' || $9::text, $10, $11, $12::bigint, CASE WHEN $7 <> 'pending' THEN $12::bigint END, $13)`,
        [
          `reply-${id}`,
          agent,
          where,
          request,
          who,
          work.thread,
          status,
          answer,
          work.parent,
          work.picked,
          work.stages === undefined ? null : JSON.stringify(work.stages),
          at,
          ended,
        ]
      );
    };
    const dayOf = async (who: Who = "member", now = NOW): Promise<DayWork> =>
      await dayWork(app, who, now, failed);
    // What one of its groups has, by the message that asked for each.
    const listed = async (
      group: "earlier" | "today" | "underway",
      who: Who = "member",
      now = NOW
    ): Promise<string[]> => {
      const day = await dayOf(who, now);
      return ids(day[group]);
    };
    // What a run came to, for someone it is not told of while it goes.
    const told = async (who: Who = "peer"): Promise<unknown[]> => {
      const day = await dayOf(who);
      expect(day.underway.items).toStrictEqual([]);
      return day.today.items.map(({ messageId, state }) => [messageId, state]);
    };
    const propose = async (reply: string): Promise<void> => {
      await admin.query(
        `INSERT INTO tool_approvals (id, reply_id, agent_id, conversation_id, requested_by, tool, args, status, created_at, expires_at)
         SELECT 'proposal', id, agent_id, conversation_id, requested_by, 'create_task', '{"title": "Call Ana", "notes": ""}', 'pending', created_at, $1 FROM agent_replies WHERE id = $2`,
        [NOW + HOUR, reply]
      );
    };
    const restrict = async (access: object | null): Promise<void> => {
      await admin.query("UPDATE people SET access = $1 WHERE id = 'member'", [
        access === null ? null : JSON.stringify(access),
      ]);
    };
    const routine = async (
      id: string,
      scope: "channel" | "me",
      owner: Who = "owner"
    ): Promise<void> => {
      await admin.query(
        `INSERT INTO routines (id, name, agent_id, conversation_id, owner, scope, prompt, days, time, enabled, created_at)
         VALUES ($1, 'Its name by now', 'scribe', 'general', $2, $3, 'Look', '[1]', '08:00', true, 1)`,
        [id, owner, scope]
      );
    };
    // A team with these people in it, and its three columns.
    const teamOf = async (
      name: string,
      ...people: Who[]
    ): Promise<{ columns: string[]; id: string }> => {
      const { team } = await teams.createTeam("owner", { name });
      await teams.setPeople("owner", team.id, { add: people, remove: [] });
      const { columns } = await boards.board("owner", team.id);
      return { columns: columns.map(({ id }) => id), id: team.id };
    };
    const card = async (
      team: { columns: string[]; id: string },
      column: number,
      title: string,
      personId: Who
    ): Promise<string> => {
      const { result } = await boards.saveCard("owner", {
        card: { columnId: team.columns[column], personId, title },
        team: team.id,
      });
      return result.id;
    };

    beforeAll(async () => {
      setLang("en");
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-day-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      admin = new Pool(connection(alpha, "admin"));
      admin.on("error", () => {
        // The server stops before this pool ends.
      });
      app = await startInstallation(alpha);
      await seedOpening(admin, 7);
      teams = new PostgresTeams(app);
      boards = new PostgresTeamBoards(app);
    }, 300_000);

    beforeEach(async () => {
      inZone("America/Sao_Paulo");
      await admin.query("DELETE FROM messages");
      await admin.query("DELETE FROM routines");
      await admin.query("DELETE FROM teams");
      await admin.query("UPDATE conversations SET archived = false");
      await restrict(null);
      failed.mockReset();
    });

    afterAll(async () => {
      await app?.end();
      await admin?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("has nothing in it for who asked for nothing", async () => {
      await asked({ id: "someone else's", who: "peer" });
      const day = await dayOf();
      nothing(day);
      // Until midnight in São Paulo.
      expect(day.refreshInMs).toBe(10 * HOUR);
      expect(failed).not.toHaveBeenCalled();
    });

    it("tells what is under way, today's and the days' before, by what happened last in each", async () => {
      await asked({ at: NOW - 3 * HOUR, id: "waits", status: "pending" });
      await asked({
        at: NOW - 4 * HOUR,
        id: "moved",
        stages: [
          { at: NOW - 4 * HOUR, stage: "thinking" },
          { at: NOW - MINUTE, stage: "writing" },
        ],
        status: "running",
      });
      await asked({ at: NOW - 2 * HOUR, id: "started", status: "running" });
      await asked({ answer: "Here", id: "answered" });
      await asked({ at: NOW - 2 * HOUR, id: "broke", status: "failed" });
      await asked({ at: NOW - 3 * HOUR, id: "ended", status: "cancelled" });
      await asked({ at: NOW - 4 * HOUR, id: "refused", status: "refused" });
      await asked({ at: NOW - DAY, id: "yesterday" });
      await asked({ at: NOW - 6 * DAY, id: "last week" });
      await asked({ at: NOW - 9 * DAY, id: "long ago" });
      const day = await dayOf();
      expect(
        day.underway.items.map(({ at, id, state }) => [id, state, at])
      ).toStrictEqual([
        ["moved", "working", NOW - MINUTE],
        ["started", "working", NOW - 2 * HOUR],
        ["waits", "queued", NOW - 3 * HOUR],
      ]);
      expect(day.today.items.map(({ id, state }) => [id, state])).toStrictEqual(
        [
          ["answered", "done"],
          ["broke", "failed"],
          ["ended", "stopped"],
          ["refused", "failed"],
        ]
      );
      expect(ids(day.earlier)).toStrictEqual(["yesterday", "last week"]);
      // It opens at the answer, in its thread.
      expect(day.today.items[0]).toStrictEqual({
        agents: ["scribe"],
        at: NOW - HOUR + MINUTE,
        conversationId: "general",
        id: "answered",
        kind: "request",
        messageId: "answered-answer",
        state: "done",
        threadId: "answered",
        title: "Answered",
      } satisfies DayRequest);
      expect(day.today.items[1]).not.toHaveProperty("threadId");
      expect(day).not.toHaveProperty("missing");
    });

    it("turns at the midnight of the installation's clock", async () => {
      // 23:30 of the day before in São Paulo, and 02:30 of the day itself in UTC.
      await asked({
        at: Date.UTC(2026, 6, 8, 2),
        ended: Date.UTC(2026, 6, 8, 2, 30),
        id: "late",
      });
      const here = await dayOf();
      expect([ids(here.today), ids(here.earlier)]).toStrictEqual([
        [],
        ["late"],
      ]);
      inZone("UTC");
      const there = await dayOf();
      expect([ids(there.today), ids(there.earlier)]).toStrictEqual([
        ["late"],
        [],
      ]);
      expect(there.refreshInMs).toBe(7 * HOUR);
      const next = await dayOf("member", NOW + 7 * HOUR);
      expect([ids(next.today), ids(next.earlier)]).toStrictEqual([
        [],
        ["late"],
      ]);
    });

    it("says each piece of work once, however many agents and attempts it took", async () => {
      await asked({ id: "both", status: "done" });
      await asked({
        agent: "planner",
        id: "both-planner",
        request: "both",
        status: "running",
      });
      await asked({ id: "again", status: "failed" });
      await asked({
        answer: "Now yes",
        ended: NOW - MINUTE,
        id: "again-2",
        parent: "again",
        request: "again",
      });
      // Asked again with other words, which the first answer is no longer to.
      await asked({ id: "edited", status: "failed" });
      await admin.query(
        "UPDATE agent_replies SET stored_version = 1 WHERE id = 'reply-edited'"
      );
      const day = await dayOf();
      expect(ids(day.underway)).toStrictEqual(["both"]);
      expect(day.underway.items[0]?.agents).toStrictEqual(["planner"]);
      expect(day.today.items.map(({ id, state }) => [id, state])).toStrictEqual(
        [["again", "done"]]
      );
    });

    it("leaves what waits on their decision to the inbox, until they decide or it is too late", async () => {
      await asked({ answer: "May I?", id: "proposes" });
      await asked({ answer: "Which one?", id: "asks", where: "dm-member" });
      // Another agent is still at it, and what it waits for comes first.
      await asked({
        agent: "planner",
        id: "proposes-planner",
        request: "proposes",
        status: "running",
      });
      await propose("reply-proposes");
      await admin.query(
        `INSERT INTO agent_questions (id, reply_id, agent_id, conversation_id, requested_by, message_id, question, status, created_at, expires_at)
         SELECT 'question', id, agent_id, conversation_id, requested_by, 'asks-answer', 'Which one?', 'open', created_at, $1 FROM agent_replies WHERE id = 'reply-asks'`,
        [NOW + HOUR]
      );
      nothing(await dayOf());
      await admin.query(
        "UPDATE tool_approvals SET status = 'done', decided_at = $1, decided_by = 'member'",
        [NOW]
      );
      await expect(listed("underway")).resolves.toStrictEqual(["proposes"]);
      await expect(listed("today")).resolves.toStrictEqual([]);
      await expect(
        listed("today", "member", NOW + HOUR)
      ).resolves.toStrictEqual(["asks"]);
    });

    it("keeps in the day a decision that the inbox doesn't show them", async () => {
      await asked({ answer: "May I?", id: "proposes", where: "ops" });
      await propose("reply-proposes");
      nothing(await dayOf());
      const held = await admin.query<{ permissions: string[] }>(
        "SELECT permissions FROM member_permissions"
      );
      const allow = async (permissions: string[]): Promise<void> => {
        await admin.query("UPDATE member_permissions SET permissions = $1", [
          permissions,
        ]);
      };
      onTestFinished(async () => {
        await allow(held.rows[0]?.permissions ?? []);
        await admin.query(
          "UPDATE conversation_people SET joined_after_seq = NULL"
        );
      });
      // They may no longer talk to agents.
      await allow(["post"]);
      await expect(listed("today")).resolves.toStrictEqual(["proposes"]);
      await allow(held.rows[0]?.permissions ?? []);
      nothing(await dayOf());
      // They left the closed channel after it was asked, and came back.
      await admin.query(
        `UPDATE conversation_people SET joined_after_seq = m.seq FROM messages m
          WHERE m.id = 'proposes' AND conversation_people.conversation_id = 'ops' AND person_id = 'member'`
      );
      await expect(listed("today")).resolves.toStrictEqual(["proposes"]);
    });

    it("tells how work goes only to who asked for it", async () => {
      await asked({ id: "hers", who: "peer" });
      await asked({ id: "hers running", status: "running", who: "peer" });
      await asked({ agent: "planner", id: "mine" });
      // Someone else's attempt at another agent, on the same message.
      await asked({ id: "mine-peer", request: "mine", who: "peer" });
      const day = await dayOf();
      expect(ids(day.underway)).toStrictEqual([]);
      expect(
        day.today.items.map(({ agents, id }) => [id, agents])
      ).toStrictEqual([["mine", ["planner"]]]);
      // The owner reads the channel too, and it isn't the owner's work.
      nothing(await dayOf("owner"));
    });

    it("says nothing of a conversation or an agent they no longer have, not even that there is more", async () => {
      await times(DAY_ROWS + 1, async (i) => {
        await asked({ id: `general ${i}` });
        await asked({ id: `general now ${i}`, status: "running" });
      });
      const hidden = { agent: "planner", where: "ops" };
      await asked({ ...hidden, id: "planned" });
      await asked({ ...hidden, id: "planning", status: "running" });
      await asked({ id: "both", where: "ops" });
      await asked({
        ...hidden,
        id: "both-planner",
        request: "both",
        status: "running",
      });
      const before = await dayOf();
      expect(before.today.more).toBeTruthy();
      expect(before.underway.more).toBeTruthy();
      // The open channel and the other agent are no longer theirs. The closed one they are in is.
      await restrict({
        agents: ["scribe"],
        channels: [],
        mode: "picked",
        sectors: [],
      });
      const after = await dayOf();
      // The agent they still see did its part, and nothing tells of the other's.
      expect(after).toStrictEqual({
        cards: { items: [] },
        earlier: { items: [] },
        refreshInMs: after.refreshInMs,
        today: {
          items: [
            {
              agents: ["scribe"],
              at: NOW - HOUR + MINUTE,
              conversationId: "ops",
              id: "both",
              kind: "request",
              messageId: "both",
              state: "done",
              title: "Both",
            },
          ],
        },
        underway: { items: [] },
      });
    });

    it("leaves out a closed channel they were taken out of, and one that was set aside", async () => {
      await asked({ id: "in ops", where: "ops" });
      await asked({ id: "in general" });
      // One whose words they took back is nobody's work any more.
      await asked({ id: "taken back", where: "ops" });
      await admin.query(
        "UPDATE messages SET deleted_at = $1, text = '' WHERE id = 'taken back'",
        [NOW]
      );
      const today = await listed("today");
      expect(today.toSorted()).toStrictEqual(["in general", "in ops"]);
      await admin.query(
        "UPDATE conversations SET archived = true WHERE id = 'ops'"
      );
      await expect(listed("today")).resolves.toStrictEqual(["in general"]);
      await admin.query(
        "UPDATE conversations SET archived = false WHERE id = 'ops'"
      );
      await admin.query(
        "DELETE FROM conversation_people WHERE conversation_id = 'ops' AND person_id = 'member'"
      );
      onTestFinished(async () => {
        await admin.query(
          "INSERT INTO conversation_people (conversation_id, person_id, joined_at) VALUES ('ops', 'member', $1)",
          [FIRST_INVITE + 4]
        );
      });
      await expect(listed("today")).resolves.toStrictEqual(["in general"]);
    });

    it("leaves out an agent that was archived or is being tried, as the inbox does", async () => {
      await asked({ agent: "planner", id: "planned" });
      await asked({ agent: "planner", id: "planning", status: "running" });
      await asked({ id: "asked" });
      onTestFinished(async () => {
        await admin.query(
          "UPDATE agents SET archived_at = NULL, testing = false WHERE id = 'planner'"
        );
      });
      await admin.query(
        "UPDATE agents SET testing = true WHERE id = 'planner'"
      );
      await expect(listed("today")).resolves.toStrictEqual(["asked"]);
      await expect(listed("underway")).resolves.toStrictEqual([]);
      await admin.query(
        "UPDATE agents SET testing = false WHERE id = 'planner'"
      );
      await expect(listed("underway")).resolves.toStrictEqual(["planning"]);
      await admin.query(
        "UPDATE agents SET archived_at = $1 WHERE id = 'planner'",
        [NOW]
      );
      const day = await dayOf();
      expect(ids(day.today)).toStrictEqual(["asked"]);
      expect(ids(day.underway)).toStrictEqual([]);
    });

    it("keeps what is from before the history limit to the owner", async () => {
      const old = FIRST_INVITE - 2 * MINUTE;
      const now = FIRST_INVITE + HOUR;
      const ask = async (who: Who): Promise<void> => {
        const before = `${who} asked before`;
        await asked({ at: old, ended: now - MINUTE, id: before, who });
        // Asked since, in a thread from before.
        const since = { at: now - MINUTE, ended: now, who };
        await asked({ ...since, id: `${who} asked there`, thread: before });
        await asked({ ...since, id: `${who} since` });
      };
      await ask("owner");
      await ask("member");
      await expect(listed("today", "member", now)).resolves.toStrictEqual([
        "member since",
      ]);
      const owners = await listed("today", "owner", now);
      expect(owners.toSorted()).toStrictEqual([
        "owner asked before",
        "owner asked there",
        "owner since",
      ]);
    });

    it("tells a channel routine's readers only of the runs that left an answer there", async () => {
      await routine("shared", "channel");
      await routine("private", "me");
      const runs = { routine: "shared", who: "owner" } as const;
      await asked({ ...runs, answer: "All good", id: "said", text: "Digest" });
      await asked({ ...runs, id: "quiet", text: "Quiet" });
      await asked({ ...runs, id: "now", status: "running", text: "Now" });
      await asked({ ...runs, id: "broke", status: "failed", text: "Broke" });
      await asked({ ...runs, answer: "Gone", id: "gone", text: "Gone" });
      await admin.query(
        "UPDATE messages SET deleted_at = $1, text = '' WHERE id = 'gone-answer'",
        [NOW]
      );
      await asked({
        answer: "For Owen",
        id: "his",
        routine: "private",
        text: "His own",
        who: "owner",
      });
      const day = await dayOf();
      expect(day.underway.items).toStrictEqual([]);
      // By the name it had when it ran, which the channel shows.
      expect(
        day.today.items.map(({ kind, messageId, title }) => [
          title,
          kind,
          messageId,
        ])
      ).toStrictEqual([["Digest", "routine", "said-answer"]]);
      const his = await dayOf("owner");
      expect(titles(his.underway)).toStrictEqual(["Now"]);
      // One that found nothing new says so to nobody.
      expect(titles(his.today).toSorted()).toStrictEqual([
        "Broke",
        "Digest",
        "Gone",
        "His own",
      ]);
    });

    it("tells them what a run that was tried again came to, while its routine is where they read", async () => {
      await routine("shared", "channel");
      const run = { request: "run", routine: "shared", who: "owner" } as const;
      await asked({ ...run, answer: "No time", id: "run", status: "failed" });
      const again = { ...run, id: "run-2", parent: "run" } as const;
      await asked({ ...again, status: "running" });
      // That it is being tried again is the owner's to know.
      await expect(told()).resolves.toStrictEqual([["run-answer", "failed"]]);
      await admin.query("DELETE FROM agent_replies WHERE id = 'reply-run-2'");
      await asked({ ...again, answer: "Here", ended: NOW - MINUTE });
      await expect(told()).resolves.toStrictEqual([["run-2-answer", "done"]]);
      await expect(told("owner")).resolves.toStrictEqual([
        ["run-2-answer", "done"],
      ]);
      // It moved to a closed channel that this one isn't in, and the member is.
      await admin.query(
        "UPDATE routines SET conversation_id = 'ops' WHERE id = 'shared'"
      );
      await expect(told()).resolves.toStrictEqual([]);
      await expect(told("member")).resolves.toStrictEqual([
        ["run-2-answer", "done"],
      ]);
    });

    it("says nothing of an agent that nobody called until it answers", async () => {
      await asked({ id: "choosing", picked: "auto", status: "running" });
      await asked({ id: "kept quiet", picked: "lead" });
      await asked({ answer: "I can help", id: "spoke", picked: "lead" });
      // They asked this one to try again, so they know of it.
      await asked({ id: "tried", picked: "lead", status: "failed" });
      await asked({
        id: "tried-2",
        parent: "tried",
        picked: "lead",
        request: "tried",
        status: "running",
      });
      const day = await dayOf();
      expect(ids(day.underway)).toStrictEqual(["tried"]);
      expect(ids(day.today)).toStrictEqual(["spoke"]);
    });

    it("has their cards that are being done, on the boards they see", async () => {
      const design = await teamOf("Design", "member", "peer");
      const sales = await teamOf("Sales", "member");
      await card(design, 1, "Cover", "member");
      await card(design, 0, "For later", "member");
      await card(design, 2, "Done with", "member");
      await card(design, 1, "Pat's", "peer");
      await card(sales, 1, "Call back", "member");
      // By what the column was at first: its name is the team's to change.
      await admin.query(
        "UPDATE team_columns SET name = 'On it' WHERE starting = 'doing'"
      );
      const { cards } = await dayOf();
      expect(
        cards.items.map(({ team, title }) => [title, team.name])
      ).toStrictEqual([
        ["Cover", "Design"],
        ["Call back", "Sales"],
      ]);
      const pats = await dayOf("peer");
      expect(titles(pats.cards)).toStrictEqual(["Pat's"]);
      // Administrators see every board, and only their own cards are their day.
      nothing(await dayOf("admin"));
      await admin.query(
        "DELETE FROM team_people WHERE team_id = $1 AND person_id = 'member'",
        [design.id]
      );
      const left = await dayOf();
      expect(titles(left.cards)).toStrictEqual(["Call back"]);
      expect(left.cards).not.toHaveProperty("more");
    });

    it("lists so many of each and says that there are others", async () => {
      const team = await teamOf("Design", "member");
      await times(DAY_ROWS, async (i) => {
        const ago = (i + 1) * MINUTE;
        await asked({ at: NOW - ago, id: `now ${i}`, status: "running" });
        await asked({ at: NOW - HOUR, ended: NOW - ago, id: `today ${i}` });
        await asked({ at: NOW - DAY - ago, id: `before ${i}` });
      });
      await admin.query(
        `INSERT INTO team_cards (id, team_id, column_id, person_id, title, position, created_at)
         SELECT 'card-' || n, $1, $2, 'member', 'card ' || n, n, 1 FROM generate_series(1, $3::int) AS n`,
        [team.id, team.columns[1], DAY_ROWS]
      );
      const full = await dayOf();
      const groups = ["underway", "today", "earlier", "cards"] as const;
      expect(
        groups.map((g) => [full[g].items.length, full[g].more])
      ).toStrictEqual(groups.map(() => [DAY_ROWS, undefined]));
      await asked({ at: NOW - 2 * HOUR, id: "one more", status: "running" });
      await asked({ at: NOW - 2 * HOUR, id: "one more today" });
      await asked({ at: NOW - 2 * DAY, id: "one more before" });
      await card(team, 1, "one more card", "member");
      const over = await dayOf();
      expect(
        groups.map((g) => [over[g].items.length, over[g].more])
      ).toStrictEqual(groups.map(() => [DAY_ROWS, true]));
      // The ones left out are the oldest.
      expect(over.today.items).toStrictEqual(full.today.items);
      expect(ids(over.underway)).not.toContain("one more");
    });

    it("names what it couldn't read, and brings the rest", async () => {
      await asked({ id: "asked" });
      await asked({ id: "going", status: "running" });
      await card(await teamOf("Design", "member"), 1, "Cover", "member");
      // Each of these columns is read by one of the three.
      const without = async (
        table: string,
        column: string
      ): Promise<Partial<DayWork>> => {
        const rename = async (from: string, to: string): Promise<void> => {
          await admin.query(
            `ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`
          );
        };
        await rename(column, "set_aside");
        try {
          return await dayOf();
        } finally {
          await rename("set_aside", column);
        }
      };
      const whole = await dayOf();
      const none = { items: [] };
      await expect(without("team_columns", "starting")).resolves.toStrictEqual({
        ...whole,
        cards: none,
        missing: ["cards"],
      });
      await expect(
        without("agent_replies", "work_stages")
      ).resolves.toStrictEqual({
        ...whole,
        missing: ["asked"],
        underway: none,
      });
      await expect(
        without("agent_replies", "finished_at")
      ).resolves.toStrictEqual({
        ...whole,
        earlier: none,
        missing: ["ended"],
        today: none,
      });
      expect(failed.mock.calls.map(([part]) => part)).toStrictEqual([
        "cards",
        "asked",
        "ended",
      ]);
      expect([
        ids(whole.today),
        ids(whole.underway),
        titles(whole.cards),
      ]).toStrictEqual([["asked"], ["going"], ["Cover"]]);
      await expect(dayOf()).resolves.not.toHaveProperty("missing");
    });

    it("answers a page for whoever signed in, and nobody who is gone", async () => {
      const methods = new Map<string, PostgresMethod>();
      const log = vi.fn<(what: string, error: unknown) => void>();
      serveDayWork(
        {
          register: (name, answer) => {
            methods.set(name, answer);
          },
        },
        app,
        log
      );
      const ask = async (id: string, params: unknown): Promise<unknown> =>
        await methods.get("dayWork")?.({
          now: NOW,
          params,
          person: { about: "", id, name: "", role: "owner" },
        });
      await asked({ id: "hers", who: "peer" });
      // Who they are now comes from the database, and never from the line.
      await expect(ask("peer", undefined)).resolves.toMatchObject({
        today: { items: [{ id: "hers" }] },
      });
      await expect(ask("member", undefined)).resolves.toMatchObject({
        today: { items: [] },
      });
      // Nor is it asked of anybody else.
      await expect(ask("member", { person: "peer" })).resolves.toMatchObject({
        today: { items: [] },
      });
      await expect(ask("member", ["peer"])).rejects.toThrow(Refusal);
      await expect(ask("nobody", undefined)).rejects.toThrow(
        "That person is no longer here."
      );
      expect(log).not.toHaveBeenCalled();
    });

    it("reads a day among years of work without running out of its time", async () => {
      await admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         SELECT 'many-' || i, 'general', 'person', CASE WHEN i % 10 = 0 THEN 'member' ELSE 'peer' END, repeat('words ', 50), $1::bigint - i * $2::bigint FROM generate_series(1, 40000) i`,
        [NOW, 15 * MINUTE]
      );
      await admin.query(
        `INSERT INTO agent_replies (id, agent_id, conversation_id, request_id, requested_by, status, created_at, started_at, finished_at)
         SELECT 'reply-' || id, 'scribe', conversation_id, id, author_id, 'done', at, at, at + 1 FROM messages WHERE id LIKE 'many-%'`
      );
      const day = await dayOf();
      expect(failed).not.toHaveBeenCalled();
      expect(day).not.toHaveProperty("missing");
      // Theirs is one every two and a half hours, for the 14 hours of today.
      expect(day.today.items).toHaveLength(5);
      expect(day.earlier).toMatchObject({ more: true });
    }, 60_000);
  }
);
