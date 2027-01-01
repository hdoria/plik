// The interface a service offered with what an agent read there (MCP Apps,
// docs/adr/0011), opened in a card of the conversation by whoever asked.
//
// An answer keeps which reading it was, never what came back: opening the card
// reads it again. Who may is read from the database each time, as for the
// agent's own calls (connector-use.ts): before the service is asked, under the
// lock a change of access waits for as the request leaves, and once more
// before anything goes to the page. Whoever lost the conversation, the agent
// or the service gets nothing of it, and neither does a card of before the
// service was signed in to again or its interfaces were closed.
//
// The page is the service's own words. It may ask for a reading, within the
// limits an agent has, and for a change, which is one more request for the
// person to approve where every other is (tool-approvals.ts): one at a time
// for each card, and none after one that nobody knows the end of.
import { randomUUID } from "node:crypto";

import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import {
  inexact,
  argumentsOf,
  SERVICE_LIMITS,
} from "../../shared/agent-service-tools";
import type { ServiceAction } from "../../shared/agent-service-tools";
import type { AgentReplyView } from "../../shared/agents";
import {
  SCREEN_CLOSED,
  SCREEN_LIMITS,
  screenPage,
  screenPath,
} from "../../shared/connector-screen";
import type {
  OpenedScreen,
  ScreenAnswer,
  ScreenResult,
} from "../../shared/connector-screen";
import { L } from "../../shared/lang";
import { TOOL_LIMITS } from "../../shared/tool-approvals";
import type { ToolLimits } from "../../shared/tool-approvals";
import { cleanIn } from "../remote-mcp/clean";
import { fingerprintOf } from "../remote-mcp/fingerprint";
import { RemoteError, remoteProblem } from "../remote-mcp/problem";
import type { RemoteProblem } from "../remote-mcp/problem";
import type { Leave } from "../remote-mcp/reach";
import type { ScreenPage } from "../remote-mcp/screens";
import type { RemoteSession, RemoteTool } from "../remote-mcp/session";
import { audit, shareAdministration } from "./administration";
import type { Asked } from "./agent-access";
import { refuseWhilePaused } from "./agent-pause";
import {
  availableServices,
  missing,
  offers,
  outcomeOf,
  readingEnded,
  settled,
} from "./connector-use";
import type { ActionOutcome, Service, ServiceUse } from "./connector-use";
import type { PostgresConnectors } from "./connectors";
import { blockedPlace, blockedRefusal, tellBlocked } from "./destinations";
import { drizzleOn } from "./drizzle";
import { stillProposed } from "./proposal-standing";
import { Refusal } from "./refusal";
import { SaidRefusal } from "./said-refusal";
import {
  agentReplies,
  connectorAccess,
  connectors,
  connectorScreens,
  messages,
  toolApprovals,
} from "./schema";
import { insertProposal } from "./tool-approvals";
import { transaction } from "./transaction";

const SERVICE_MS = 20_000;
const MINUTE = 60_000;
// How long a page waits for the frame it was opened for, how many do and how
// many of them for one person.
const WAITS_MS = 30_000;
const MAX_WAITING = 50;
const MAX_WAITING_EACH = 5;

const closed = (): never => {
  throw new Refusal(L("shared.connectorScreen.closed"), SCREEN_CLOSED);
};
const no = (say: () => string): never => {
  throw new SaidRefusal(say);
};

const PAGE_PROBLEMS: Record<
  Extract<ScreenPage, { problem: unknown }>["problem"],
  () => string
> = {
  invalid: () => L("core.screens.invalid"),
  origins: () => L("core.screens.origins"),
  "too-large": () => L("core.screens.tooLarge"),
};
const failed = (problem: RemoteProblem): string =>
  L(problem === "too-large" ? "core.screens.tooLarge" : "core.screens.failed");

type Kept = typeof connectorScreens.$inferSelect;
// A card that may be used now, and with what.
interface Standing {
  asked: Asked;
  kept: Kept;
  service: Service;
}

// The interface an answer came with, in the transaction that writes it. Every
// reading there was just found to stand.
export async function keepScreen(
  c: PoolClient,
  replyId: string,
  uses: readonly ServiceUse[]
): Promise<void> {
  const use = uses.findLast((u) => u.screen !== undefined);
  if (use?.screen !== undefined) {
    await drizzleOn(c).insert(connectorScreens).values({
      args: use.screen.args,
      connectorId: use.connectorId,
      grantedAt: use.grantedAt,
      replyId,
      screensAt: use.screen.at,
      signedInAt: use.signedInAt,
      tool: use.screen.tool,
    });
  }
}

// The cards these replies may still open, by reply: what their person sees.
// Opening one looks at all of it again.
export async function screensOn(
  c: PoolClient,
  replyIds: readonly string[]
): Promise<Map<string, Pick<AgentReplyView, "screen">>> {
  const rows = await drizzleOn(c)
    .select({
      replyId: connectorScreens.replyId,
      service: connectors.name,
    })
    .from(connectorScreens)
    .innerJoin(agentReplies, eq(agentReplies.id, connectorScreens.replyId))
    .innerJoin(
      connectors,
      and(
        eq(connectors.id, connectorScreens.connectorId),
        eq(connectors.status, "ready"),
        eq(connectors.screensAt, connectorScreens.screensAt),
        eq(connectors.signedInAt, connectorScreens.signedInAt)
      )
    )
    .innerJoin(
      connectorAccess,
      and(
        eq(connectorAccess.connectorId, connectorScreens.connectorId),
        eq(connectorAccess.agentId, agentReplies.agentId),
        eq(connectorAccess.grantedAt, connectorScreens.grantedAt)
      )
    )
    .where(inArray(connectorScreens.replyId, [...replyIds]));
  return new Map(
    rows.map(({ replyId, service }) => [replyId, { screen: { service } }])
  );
}

// The card of this answer of theirs, or why there is none. Takes the
// administration lock, and the conversation's row until the commit.
async function standing(
  c: PoolClient,
  personId: string,
  replyId: string
): Promise<Standing> {
  await shareAdministration(c);
  const [found] = await drizzleOn(c)
    .select({
      agentId: agentReplies.agentId,
      conversationId: agentReplies.conversationId,
      kept: connectorScreens,
    })
    .from(connectorScreens)
    .innerJoin(agentReplies, eq(agentReplies.id, connectorScreens.replyId))
    .innerJoin(messages, eq(messages.id, agentReplies.answerId))
    .where(
      and(
        eq(connectorScreens.replyId, replyId),
        eq(agentReplies.requestedBy, personId),
        eq(agentReplies.status, "done"),
        isNull(agentReplies.storedVersion),
        isNull(messages.deletedAt)
      )
    );
  if (found === undefined) {
    return closed();
  }
  const { agentId, conversationId, kept } = found;
  const still = await stillProposed(c, {
    agentId,
    conversationId,
    id: replyId,
    replyId,
    requestedBy: personId,
  });
  if (still === undefined || still.asked.routine !== undefined) {
    return closed();
  }
  const { asked } = still;
  const services = await availableServices(c, asked);
  const service = services.find(
    ({ grantedAt, row }) =>
      row.id === kept.connectorId &&
      grantedAt === kept.grantedAt &&
      row.signedInAt === kept.signedInAt &&
      row.screensAt === kept.screensAt
  );
  if (service === undefined) {
    return closed();
  }
  await refuseWhilePaused(c);
  return { asked, kept, service };
}

const tooMuch = (v: unknown, limit: number): boolean =>
  JSON.stringify(v).length > limit;

// What the service answered, as its page may have it.
function shown(
  {
    _meta,
    content,
    isError,
    structuredContent,
  }: Awaited<ReturnType<RemoteSession["call"]>>,
  clean: (text: string) => string
): ScreenResult {
  const result = {
    content: content.map((part) => cleanIn(part, clean)),
    ...(isError === true ? { isError } : {}),
    ...(structuredContent === undefined
      ? {}
      : { structuredContent: cleanRecord(structuredContent, clean) }),
    ...(_meta === undefined ? {} : { _meta: cleanRecord(_meta, clean) }),
  };
  return tooMuch(result, SCREEN_LIMITS.result)
    ? no(PAGE_PROBLEMS["too-large"])
    : result;
}

const cleanRecord = (
  held: Record<string, unknown>,
  clean: (text: string) => string
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(held).map(([key, v]) => [clean(key), cleanIn(v, clean)])
  );

// The card's row is held first: two requests at once come one after the other.
async function makeRoom(
  c: PoolClient,
  replyId: string,
  now: number
): Promise<void> {
  const db = drizzleOn(c);
  await db
    .select({ id: connectorScreens.replyId })
    .from(connectorScreens)
    .where(eq(connectorScreens.replyId, replyId))
    .for("update");
  const [last] = await db
    .select()
    .from(toolApprovals)
    .where(eq(toolApprovals.replyId, replyId))
    .for("update");
  if (last === undefined) {
    return;
  }
  if (
    last.status === "running" ||
    (last.status === "pending" && now < last.expiresAt)
  ) {
    no(() => L("core.screens.waiting"));
  }
  if (last.status === "unknown") {
    no(() => L("core.screens.unsure"));
  }
  await db.delete(toolApprovals).where(eq(toolApprovals.id, last.id));
}

// What is done with the service while a card is open.
interface Within {
  // One of the service's readings, whose end the history tells.
  ask: (
    tool: string,
    args: Record<string, unknown>
  ) => ReturnType<RemoteSession["call"]>;
  clean: (text: string) => string;
  leave: Leave;
  session: RemoteSession;
  // The tool as the service offers it now.
  tool: RemoteTool | undefined;
}

export class ConnectorScreens {
  private readonly pool: Pool;
  private readonly connectors: PostgresConnectors;
  private readonly changed: (personId: string, conversationId: string) => void;
  private readonly limits: ToolLimits;
  // Pages read and not yet in their frames, by an address nobody can guess.
  private readonly waiting = new Map<
    string,
    { at: number; page: string; personId: string }
  >();
  private readonly asking = new Map<string, { now: number; times: number[] }>();
  private readonly stopping = new AbortController();

  constructor(
    pool: Pool,
    services: PostgresConnectors,
    o: {
      // Whose replies changed, and where.
      changed: (personId: string, conversationId: string) => void;
      limits?: Partial<ToolLimits>;
    }
  ) {
    this.pool = pool;
    this.connectors = services;
    this.changed = o.changed;
    this.limits = { ...TOOL_LIMITS, ...o.limits };
  }

  stop(): void {
    this.stopping.abort();
    this.waiting.clear();
  }

  // ---------- opening ----------

  // The page and the reading it is about, made again.
  async open(personId: string, replyId: string): Promise<OpenedScreen> {
    return await this.counted(personId, async () => {
      const { kept } = await this.stands(personId, replyId);
      const { page, result } = await this.within(
        { personId, replyId, tool: kept.tool },
        async ({ ask, clean, leave, session, tool }) => {
          if (tool === undefined || !tool.reads || tool.screen === null) {
            return no(() => L("core.screens.gone"));
          }
          const read = await session.screen(tool.screen, leave);
          if ("problem" in read) {
            return no(PAGE_PROBLEMS[read.problem]);
          }
          const answer = await ask(tool.name, kept.args);
          return answer.isError === true
            ? no(() => L("core.screens.failed"))
            : { page: read.page, result: shown(answer, clean) };
        }
      );
      return {
        arguments: kept.args,
        ...this.hold(personId, page),
        result,
      };
    });
  }

  // Nobody's pages take the place of somebody else's.
  private hold(
    personId: string,
    page: string
  ): Pick<OpenedScreen, "key" | "page"> {
    const now = Date.now();
    for (const [id, { at }] of this.waiting) {
      if (now - at > WAITS_MS) {
        this.waiting.delete(id);
      }
    }
    const [oldest, ...rest] = [...this.waiting].filter(
      ([, held]) => held.personId === personId
    );
    if (oldest !== undefined && rest.length + 1 >= MAX_WAITING_EACH) {
      this.waiting.delete(oldest[0]);
    }
    if (this.waiting.size >= MAX_WAITING) {
      return no(() => L("core.screens.busy"));
    }
    const id = randomUUID();
    const key = randomUUID();
    this.waiting.set(id, { at: now, page: screenPage(page, key), personId });
    return { key, page: screenPath(id) };
  }

  // One page, once, for whoever opened it.
  take(personId: string, id: string): string | undefined {
    const held = this.waiting.get(id);
    if (held?.personId !== personId) {
      return undefined;
    }
    this.waiting.delete(id);
    return Date.now() - held.at > WAITS_MS ? undefined : held.page;
  }

  // ---------- what its page asks for ----------

  async call(
    personId: string,
    replyId: string,
    asked: { arguments: unknown; tool: string }
  ): Promise<ScreenAnswer> {
    const args = argumentsOf(asked.arguments, SERVICE_LIMITS.proposed);
    if (args === undefined || inexact(args)) {
      return no(() => L("core.screens.arguments"));
    }
    return await this.counted(personId, async () => {
      const proposed = await this.propose(personId, replyId, asked.tool, args);
      if (proposed !== null) {
        this.changed(personId, proposed.conversationId);
        return { approval: proposed.id };
      }
      if (tooMuch(args, SERVICE_LIMITS.read)) {
        return no(() => L("core.screens.arguments"));
      }
      const result = await this.within(
        { personId, replyId, tool: asked.tool },
        async ({ ask, clean, tool }) =>
          tool === undefined || !tool.reads || tool.audience === "model"
            ? no(() => L("core.screens.notOffered"))
            : shown(await ask(tool.name, args), clean)
      );
      return { result };
    });
  }

  // Null for a tool that only reads. Any other leaves one request for the
  // person, in place of the card's last one, which ended.
  private async propose(
    personId: string,
    replyId: string,
    name: string,
    args: Record<string, unknown>
  ): Promise<{ conversationId: string; id: string } | null> {
    return await transaction(this.pool, async (c) => {
      const { asked, kept, service } = await standing(c, personId, replyId);
      const [tool] = await offers(c, service.row.id, name);
      if (tool === undefined || tool.audience === "model") {
        return no(() => L("core.screens.notOffered"));
      }
      if (tool.reads) {
        return null;
      }
      if (service.level !== "write") {
        return no(() => L("core.screens.readOnly"));
      }
      if (missing(tool.inputSchema, args).length > 0) {
        return no(() => L("core.screens.arguments"));
      }
      const now = Date.now();
      await makeRoom(c, replyId, now);
      const action: ServiceAction = {
        arguments: args,
        connectorId: service.row.id,
        fingerprint: fingerprintOf(tool),
        grantedAt: service.grantedAt,
        readOutside: true,
        screen: kept.screensAt,
        service: service.name,
        signedInAt: service.row.signedInAt,
        tool: tool.name,
      };
      const conversationId = asked.conversation.id;
      const id = await insertProposal(
        c,
        {
          agentId: asked.agent.id,
          conversationId,
          id: replyId,
          requestedBy: personId,
        },
        { args: action, tool: "service_propose" },
        now,
        this.limits
      );
      return { conversationId, id };
    });
  }

  // ---------- the service ----------

  private async stands(personId: string, replyId: string): Promise<Standing> {
    return await transaction(
      this.pool,
      async (c) => await standing(c, personId, replyId)
    );
  }

  // `work` with the service, asked again what it offers. What stops a request
  // as it leaves is told as it was, since the protocol's own steps would call
  // it something else.
  private async within<T>(
    {
      personId,
      replyId,
      tool,
    }: {
      personId: string;
      replyId: string;
      tool: string;
    },
    work: (w: Within) => Promise<T>
  ): Promise<T> {
    const first = await this.stands(personId, replyId);
    const { row } = first.service;
    let stopped: unknown;
    const told: { entry?: string; outcome: ActionOutcome } = {
      outcome: "unknown",
    };
    const leave: Leave = async (go) => {
      try {
        await transaction(this.pool, async (c) => {
          const { asked, service } = await standing(c, personId, replyId);
          const place = await blockedPlace(c, service.row.origin);
          if (place !== undefined) {
            throw new RemoteError("blocked", place);
          }
          // Opening a card asks for two things: one use all the same.
          told.entry ??= await audit(c, {
            actor: personId,
            at: Date.now(),
            detail: {
              agent: asked.agent.name,
              name: service.name,
              // Until its end is known.
              outcome: told.outcome,
              screen: "yes",
              tool,
            },
            kind: "connector.used",
            target: service.row.id,
          });
          go();
        });
      } catch (error) {
        stopped = error;
        throw error;
      }
    };
    try {
      const done = await this.connectors.withService(
        row,
        async (session, used, clean) => {
          const found = await session.tools();
          await this.connectors.learn(used, found);
          return await work({
            ask: async (name, args) => {
              const end = await settled(session.call(name, args, leave));
              told.outcome = outcomeOf(end);
              if ("answer" in end) {
                return end.answer;
              }
              throw new RemoteError(end.problem);
            },
            clean,
            leave,
            session,
            tool: found.tools.find((t) => t.name === tool),
          });
        },
        AbortSignal.any([this.stopping.signal, AbortSignal.timeout(SERVICE_MS)])
      );
      // Taken away while the service was answering: none of it goes out.
      await this.stands(personId, replyId);
      return done;
    } catch (error) {
      throw await this.said(stopped ?? error, first, personId);
    } finally {
      if (told.entry !== undefined) {
        await readingEnded(this.pool, told.entry, told.outcome);
      }
    }
  }

  // Never in the service's words.
  private async said(
    error: unknown,
    { asked, service }: Standing,
    actor: string
  ): Promise<unknown> {
    if (error instanceof Refusal) {
      return error;
    }
    if (error instanceof RemoteError && error.problem === "blocked") {
      const { place } = error;
      await transaction(this.pool, async (c) => {
        await tellBlocked(drizzleOn(c), {
          actor,
          agent: asked.agent.name,
          at: Date.now(),
          name: service.name,
          place,
          target: service.row.id,
        });
      });
      return blockedRefusal(place);
    }
    const problem = remoteProblem(error);
    return new SaidRefusal(() => failed(problem));
  }

  // A few at a time and so many a minute, whatever the page around it lets by.
  private async counted<T>(
    personId: string,
    work: () => Promise<T>
  ): Promise<T> {
    const since = Date.now() - MINUTE;
    for (const [id, { now, times }] of this.asking) {
      if (now === 0 && !times.some((at) => at > since)) {
        this.asking.delete(id);
      }
    }
    const mine = this.asking.get(personId) ?? { now: 0, times: [] };
    mine.times = mine.times.filter((at) => at > since);
    if (
      mine.now >= SCREEN_LIMITS.atOnce ||
      mine.times.length >= SCREEN_LIMITS.perMinute
    ) {
      return no(() => L("core.screens.busy"));
    }
    mine.now += 1;
    mine.times.push(Date.now());
    this.asking.set(personId, mine);
    try {
      return await work();
    } finally {
      mine.now -= 1;
    }
  }
}
