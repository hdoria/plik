// Tools an agent proposes on PostgreSQL and the decision of whoever asked (src/shared/tool-approvals.ts, migration
// 0009): create_channel, a closed channel with only that person in it, create_task, a to-do on their board (tasks.ts,
// migration 0077), create_routine, a routine of theirs in their conversation with the agent (routines.ts, migration
// 0080), remember, a note the agent keeps of that conversation (agent-memories.ts, migration 0086), create_wiki_page and
// edit_wiki_page, a page of the team's wiki (wiki-proposals.ts, migration 0093), create_document, a text file in a folder
// of Documentos (document-proposals.ts, migration 0097), use_network, the same answer again on a computer that reaches
// the internet (AgentReplies.online, migration 0105), and service_propose, one call that changes something in a
// connected service (connector-use.ts, migration 0057).
//
// - Offered: a call to the AI service carries a tool only for whoever holds what running it takes now
//   (create_channels; a board everyone has; routines, for whoever may call the agent; a memory of where they are
//   talking; a wiki page, for whoever calls an agent that reads the wiki; a document, while there is a folder that the
//   agent reads there and they may change), read in the call's own transaction (offered-tools.ts, AgentReplies.run). A routine only in their own conversation with the agent, where it will answer.
//   In a routine's run, a to-do, a wiki page or a document, for whoever saved it last (routine-requests.ts).
// - Proposed: an answer with one valid call leaves one pending proposal, written with the agent's message in its
//   transaction, after it checked again that whoever called may still have the answer and still holds what it takes
//   (insertProposal). Nothing runs then.
// - Decided: only by whoever asked, with their sign-in (decide). In one transaction: the proposal locked, its time,
//   whoever asked as they are now (here, reading the conversation it came from and the message that called, allowed
//   to call the agent there, seeing the agent, holding what the tool takes), then what it makes by the rule of the
//   screen that makes the same (makeChannel, addTask, saveRoutine, keepMemory, the wiki's put, the
//   documents' keepFile) and the decision written with it. A decision already taken, a
//   second click or a page racing another page, finds it decided and changes nothing: one of what it makes
//   at most. Words they changed on the card (src/shared/proposal-edits.ts) are written with the decision, in place of
//   the agent's, and are what runs; a decision that isn't taken keeps none of them.
//   Events go out after the commit, to whoever asked only: the new channel (theirs alone) or their board, and their
//   replies there. Every page hears of the wiki, and of a document whoever sees its folder. The team's history says who
//   approved a to-do, a memory, a wiki page or a document of which agent, never its words: no role reads a board, and a memory is for who reads its conversation.
//
// The internet makes nothing here either: the approval leaves one new attempt at that answer. What only keeps that
// waiting, such as a computer that isn't connected or no room for one more answer, refuses the approval, and the
// proposal still waits.
//
// Whoever asked lost something before deciding: the proposal ends as revoked and runs nothing. A name taken in a
// channel they read, a board that is full, an agent with all the routines it may run or that keeps no more of that
// conversation, a wiki that is full or has that title, documents with no room for one more, or a date that passed:
// failed, and nothing is made. A wiki page that is no longer as the agent read it, or a folder that is no longer the one
// the card showed: changed, and it stays as it is. Past its time: expired, written by a sweep
// (expire) or by whoever decides first.
//
// A service's call can't run inside the decision: the network is outside any transaction. The decision claims it as
// running, so nobody approves it twice, and it runs once right after, everything checked again as it leaves. How it
// ended is written when it does; one a stopped server left running ends as unknown at the next start, never sent again.
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, lte, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { L } from '../../shared/lang'
import type { ServiceAction } from '../../shared/agent-service-tools'
import { approvedWith, editableOf } from '../../shared/proposal-edits'
import type { AgentReplyView } from '../../shared/agents'
import { momentOf, outcomeLine, proposalView, TOOL_LIMITS, TOOL_NAMES } from '../../shared/tool-approvals'
import type { Proposal, ProposalStatus, ToolLimits, ToolName, ToolProposalView } from '../../shared/tool-approvals'
import { audit, shareAdministration } from './administration'
import type { Asked } from './agent-access'
import type { AgentReplies } from './agent-replies'
import type { KnowledgeRead } from './agent-knowledge'
import { readsOnlyWiki } from './agent-knowledge'
import { keepMemory } from './agent-memories'
import { neverPausedSince, refuseWhilePaused } from './agent-pause'
import { ownerIdIn } from './agents'
import type { ActionEnd, ConnectorUse } from './connector-use'
import { tellAction } from './connector-use'
import { makeChannel } from './channels'
import { conversationAt } from './chat'
import type { ChatDelivery } from './chat'
import type { Waiting } from './document-approvals'
import { DocumentProposals, foldersShown, PLACE_CHANGED } from './document-proposals'
import type { ShownFolder } from './document-proposals'
import { drizzleOn } from './drizzle'
import { namesRead } from './history'
import { rulingOn, unapprovable } from './proposal-approval'
import type { Carriers } from './proposal-approval'
import { stillProposed } from './proposal-standing'
import { Refusal } from './refusal'
import { saveRoutine } from './routines'
import { agentReplies, agents, toolApprovals } from './schema'
import { addTask } from './tasks'
import { transaction } from './transaction'
import { PAGE_CHANGED, pageStands, WikiProposals } from './wiki-proposals'

// How a proposal the screen's own rule refused ends: a wiki page that changed since the agent read it says so, and so does
// a folder that isn't the one the card showed.
const endedBy = ({ code }: Refusal): ProposalStatus => (code === PAGE_CHANGED || code === PLACE_CHANGED ? 'changed' : 'failed')

// What of those a round of an answer carries: all but a change to a page before it looks anything up, and after that only
// the wiki's, while it read nothing but the wiki. A change, once it read a page. The last round proposes nothing.
export function heldAfter(held: readonly ToolName[], { last, looked, results }: { last: boolean; looked: readonly string[]; results: readonly KnowledgeRead[] }): ToolName[] {
  if (looked.length === 0) {
    return held.filter((tool) => tool !== 'edit_wiki_page')
  }
  const wiki = !last && looked.length === results.length && readsOnlyWiki(results)
  const read = results.some(({ call, pages }) => call.name === 'wiki_read' && pages !== undefined)
  return held.filter((tool) => wiki && (tool === 'create_wiki_page' || (tool === 'edit_wiki_page' && read)))
}

// A reply's proposal, pending, in the transaction that writes the agent's message (the gate of AgentReplies.answer). `id`:
// its number, where whoever asks for it gives it one.
export async function insertProposal(c: PoolClient, reply: { id: string; agentId: string; conversationId: string; requestedBy: string }, p: Proposal, now: number, limits: ToolLimits, id: string = randomUUID()): Promise<string> {
  await drizzleOn(c)
    .insert(toolApprovals)
    .values({ id, replyId: reply.id, agentId: reply.agentId, conversationId: reply.conversationId, requestedBy: reply.requestedBy, tool: p.tool, args: p.args, createdAt: now, expiresAt: now + limits.ttlMs })
  return id
}

// A proposal whose request was deleted has no arguments left (message-edits.ts), nor has one whose memory was, or one
// never made, or whose document is gone for good, that lost its words (proposal-words.ts): nobody reads it any more.
const kept = sql`${toolApprovals.args} <> '{}'::jsonb`

function proposalIn({ args }: Pick<Row, 'args'>): Proposal {
  if ('connectorId' in args) {
    return { args, tool: 'service_propose' }
  }
  if ('reason' in args) {
    return { args, tool: 'use_network' }
  }
  if ('text' in args) {
    return { args, tool: 'remember' }
  }
  if ('schedule' in args) {
    return { args, tool: 'create_routine' }
  }
  if ('folder' in args) {
    return { args, tool: 'create_document' }
  }
  if ('before' in args) {
    return { args, tool: 'edit_wiki_page' }
  }
  if ('body' in args) {
    return { args, tool: 'create_wiki_page' }
  }
  return 'title' in args ? { args, tool: 'create_task' } : { args, tool: 'create_channel' }
}

// Whether the card of a service's own interface asked for it (connector-screens.ts), not the agent.
export const fromScreen = ({ args }: Pick<Row, 'args'>): Pick<AgentReplyView, 'approvalFromScreen'> => ('screen' in args ? { approvalFromScreen: true } : {})

// The proposals on these replies, by reply, as whoever asked reads them, whether each can't be approved now and whether
// a card asked for it.
export async function proposalsOn(c: PoolClient, personId: string, replyIds: readonly string[], now: number, by: Carriers): Promise<Map<string, Pick<AgentReplyView, 'approvalFromScreen' | 'approvalUnavailable' | 'proposal'>>> {
  const rows = await drizzleOn(c).select().from(toolApprovals)
    .where(and(eq(toolApprovals.requestedBy, personId), sql`${toolApprovals.replyId} = ANY (${sql.param(replyIds)}::text[])`, kept))
  const folders = await foldersOf(c, personId, rows)
  const held = await heldBack(c, personId, rows, now, by)
  return new Map(rows.map((r) => [r.replyId, { proposal: proposalOfRow(r, now, folders), ...(held.has(r.id) ? { approvalUnavailable: true } : {}), ...fromScreen(r) }]))
}

// Which of these proposals of theirs wait, but can't be approved now, by id. In a read-only snapshot.
export const heldBack = async (c: PoolClient, personId: string, rows: readonly Row[], now: number, by: Carriers): Promise<ReadonlySet<string>> =>
  await unapprovable(c, rows.filter((row) => row.requestedBy === personId && row.status === 'pending' && now < row.expiresAt).map((row) => ({ proposal: proposalIn(row), row })), by)

// Whether approving this one would do anything, for the next run of the routine that asked for it. That a page of the
// wiki changed since, its card says only once they decide.
export async function canApprove(c: PoolClient, personId: string, id: string, now: number, by: Carriers): Promise<boolean> {
  const [row] = await drizzleOn(c).select().from(toolApprovals).where(eq(toolApprovals.id, id))
  if (row?.requestedBy !== personId) {
    return false
  }
  const held = await heldBack(c, personId, [row], now, by)
  if (held.size > 0) {
    return false
  }
  const proposal = proposalIn(row)
  return (proposal.tool !== 'create_wiki_page' && proposal.tool !== 'edit_wiki_page') || await pageStands(c, proposal)
}

// The folders these proposals of theirs name, by id, as they see them now.
export const foldersOf = async (c: PoolClient, personId: string, rows: readonly Pick<Row, 'args'>[]): Promise<ReadonlyMap<string, ShownFolder>> =>
  await foldersShown(c, personId, rows.flatMap(({ args }) => ('folder' in args ? args.folder : [])))

// "I approve", typed or said in a call, decides nothing: without this the agent proposes the same again, on a second card.
const STILL_WAITS = 'Only its card in the app decides it, never their words. Do not propose it again unless they want it different: say that the card is waiting.'

// What became of what these messages of the agent proposed to whoever asks now, a service's calls apart, by message:
// what its next answer in their DM is told (AgentReplies.request).
export async function proposalOutcomes(c: PoolClient, a: Asked, messageIds: string[], now: number): Promise<Map<string, string>> {
  const rows = await drizzleOn(c)
    .select({ proposal: toolApprovals, messageId: agentReplies.answerId })
    .from(toolApprovals)
    .innerJoin(agentReplies, eq(agentReplies.id, toolApprovals.replyId))
    .where(and(eq(toolApprovals.requestedBy, a.person.id), eq(toolApprovals.conversationId, a.conversation.id), inArray(toolApprovals.tool, [...TOOL_NAMES]), inArray(agentReplies.answerId, messageIds), kept))
  if (rows.length === 0) {
    return new Map()
  }
  const names = await namesRead(c, { ownerId: await ownerIdIn(c), person: a.person }, rows.flatMap((r) => r.proposal.channelId ?? []))
  const told = new Map<string, string>()
  for (const { proposal, messageId } of rows) {
    const view = proposalOfRow(proposal, now)
    const line = view.tool === 'service_propose' ? undefined : outcomeLine(view, names.get(proposal.channelId ?? ''))
    if (messageId !== null && line !== undefined) {
      told.set(messageId, view.status === 'pending' ? `${line} ${STILL_WAITS}` : line)
    }
  }
  return told
}

type Row = typeof toolApprovals.$inferSelect

// Ended by its time alone, and still with the words its card shows.
const lapsed = ({ args, status }: Row): boolean => status === 'expired' && Object.keys(args).length > 0

// `folders`: the folders whoever reads it sees (foldersOf). Without it, no folder is named.
export const proposalOfRow = (r: Row, now: number, folders?: ReadonlyMap<string, ShownFolder>): ToolProposalView => {
  const proposal = proposalIn(r)
  const view = proposalView({ ...proposal, id: r.id, status: r.status, channelId: r.channelId, createdAt: r.createdAt, expiresAt: r.expiresAt, decidedAt: r.decidedAt }, now)
  if (proposal.tool === 'create_document' && view.tool === proposal.tool) {
    const { folder: folderId } = proposal.args
    const folder = folders?.get(folderId)
    return folder === undefined ? view : { ...view, folder: folder.path, folderId, ...(folder.waits ? { waits: true } : {}) }
  }
  const editable = view.status === 'pending' ? editableOf(proposal) : undefined
  return editable ? { ...view, editable } : view
}

// The proposal in the words whoever asked approves, when they send any: they take the place of the agent's. A refusal
// has none to take, and one that expired keeps the agent's.
function inTheirWords(row: Row, decision: 'approved' | 'refused', now: number, texts: unknown): Proposal | undefined {
  if (texts === undefined || now >= row.expiresAt) {
    return undefined
  }
  const theirs = decision === 'approved' ? approvedWith(proposalIn(row), texts) : undefined
  if (theirs === undefined) {
    throw new Refusal(L('core.toolApprovals.cantUseText'))
  }
  return theirs
}

export interface ToolApprovalsOptions {
  // Where a committed change's events go (PostgresChat.announce).
  announce: (out: ChatDelivery[], conversationId?: string) => void
  // Told once a decision committed: whose replies changed and where (as AgentRepliesOptions.changed).
  changed?: (personId: string, conversationId: string) => void
  // The same, of a page saved in the wiki, which everyone reads.
  wikiChanged?: () => void
  // The same, of a document saved, to those who see its folder.
  documentsChanged?: (personIds: string[]) => void
  // The same, of one that waits for approval in its folder, to those who decide there.
  documentWaits?: (file: Waiting) => void
  limits?: Partial<ToolLimits>
  // What answers again with the internet, once it is approved: `online` in the decision's transaction, `approved` after
  // it. Unset: one left over can't be approved.
  replies?: Pick<AgentReplies, 'approved' | 'online'>
  // Where agents run code (computers.ts). Unset: no answer is ever given the internet.
  computers?: Carriers['computers']
  // What runs a call to a connected service. Unset: none is ever proposed, and one left over can't be approved.
  services?: ConnectorUse
  // A call ended and that could not be written: it reads as unknown from then on.
  failed?: (error: unknown) => void
}

// Whoever asked and approved, as they are when the call leaves. No one, once agents were paused after the approval,
// even if they work again by now.
async function stillMay(c: PoolClient, row: Row, revision: number): Promise<Asked | undefined> {
  await shareAdministration(c)
  const db = drizzleOn(c)
  const [now] = await db.select({ status: toolApprovals.status }).from(toolApprovals).where(eq(toolApprovals.id, row.id)).for('update')
  const still = now?.status === 'running' && (await neverPausedSince(c, revision)) ? await stillProposed(c, row) : undefined
  return still?.asked
}

interface Made {
  channelId?: string
  // Who sees the document it saved, and what is kept of the proposal: the name the file has and which one it is.
  documents?: string[]
  // The same document, where its folder asks for approval.
  waits?: Waiting | undefined
  args?: Proposal['args']
  events: ChatDelivery[]
  wiki?: boolean
}
// A decision as it is written, with what it made or the call it lets go.
interface Decided extends Partial<Made> {
  row: Row
  call?: { action: ServiceAction; revision: number }
  online?: boolean
}

// Who approved what of which agent, without its words.
async function tellApproved(c: PoolClient, row: Row, now: number, edited = false): Promise<void> {
  const [agent] = await drizzleOn(c).select({ name: agents.name }).from(agents).where(eq(agents.id, row.agentId))
  await audit(c, { actor: row.requestedBy, at: now, detail: { agent: agent?.name ?? '', tool: row.tool, ...(edited ? { edited: 'yes' } : {}), ...('routine' in row.args ? { routine: 'yes' } : {}) }, kind: 'agent.proposal', target: row.agentId })
}

// What an approved proposal makes, in the decision's transaction: by createChannel's rule, a closed channel with only
// whoever asked in it; by the board's, a to-do at the top of their list; by the editor's, a personal routine that the
// agent answers in the conversation it was asked in, turned on; by the wiki's, a page of it; by the documents', a file in a
// folder; or what the agent keeps of that conversation.
async function make(c: PoolClient, row: Row, proposal: Exclude<Proposal, { tool: 'service_propose' | 'use_network' }>, by: { asked: Asked; documents: DocumentProposals; personal: boolean; wiki: WikiProposals }, now: number): Promise<Made> {
  const who = row.requestedBy
  if (proposal.tool === 'create_channel') {
    const { events, id } = await makeChannel(c, { id: who }, { ...proposal.args, people: [] }, now)
    return { channelId: id, events }
  }
  if (proposal.tool === 'remember') {
    await keepMemory(c, row, proposal.args.text, now)
    await tellApproved(c, row, now)
    return { events: [] }
  }
  if (proposal.tool === 'create_wiki_page' || proposal.tool === 'edit_wiki_page') {
    const changed = await by.wiki.keep(c, who, proposal, now)
    await tellApproved(c, row, now)
    return { events: [], wiki: changed }
  }
  if (proposal.tool === 'create_document') {
    const { document, name, tell, waits } = await by.documents.keep(c, by.asked, by.personal, proposal.args, now)
    await tellApproved(c, row, now)
    return { args: { ...proposal.args, document, name }, documents: tell, events: [], waits }
  }
  if (proposal.tool === 'create_routine') {
    // The team's history gets the routine's own entry, which leaves the agent out as for any other.
    await saveRoutine(c, who, { ...proposal.args, agentId: row.agentId, conversationId: row.conversationId, enabled: true, scope: 'me' }, now)
    return { events: [{ event: { type: 'routines_changed' }, to: who }] }
  }
  const { byAgent, due, notes, title } = proposal.args
  await addTask(c, who, { title, ...(notes === undefined ? {} : { notes }), ...(due === undefined ? {} : { dueAt: momentOf(due) }), ...(byAgent ? { agentId: row.agentId } : {}) }, now)
  await tellApproved(c, row, now, proposal.args.edited)
  return { events: [{ event: { for: who, type: 'tasks' }, to: who }] }
}

export class ToolApprovals {
  readonly limits: ToolLimits
  // What an approval may need to run, for whoever shows what waits (inbox.ts).
  readonly carriers: Carriers
  // Calls to services running now.
  private readonly jobs = new Set<Promise<void>>()
  private stopping = new AbortController()
  private readonly wiki: WikiProposals
  private readonly documents: DocumentProposals

  constructor(
    private readonly pool: Pool,
    private readonly o: ToolApprovalsOptions
  ) {
    this.wiki = new WikiProposals(pool)
    this.documents = new DocumentProposals(pool)
    this.limits = { ...TOOL_LIMITS, ...o.limits }
    this.carriers = { ...(o.computers && o.replies ? { computers: o.computers } : {}), ...(o.services ? { services: o.services } : {}) }
  }

  // At a server's start: a call it left running may have happened, so it is not sent again. What expired while it was
  // stopped ends too, with no page yet to tell.
  async start(now = Date.now()): Promise<void> {
    this.stopping = new AbortController()
    await this.endLate(now)
    const left = await transaction(this.pool, (c) => drizzleOn(c).select().from(toolApprovals).where(eq(toolApprovals.status, 'running')))
    await Promise.all(left.map(async (row) => {
      await this.close(row, { outcome: 'unknown' }, now)
    }))
  }

  // Proposals past their time end as expired, and an open page hears it.
  async expire(now: number): Promise<void> {
    const ended = await this.endLate(now)
    // Each page reads its conversation again once, however many ended there.
    for (const row of new Map(ended.map((r) => [`${r.requestedBy} ${r.conversationId}`, r])).values()) {
      this.tell(row)
    }
  }

  // One being decided at this moment is left to that decision.
  private async endLate(now: number): Promise<Row[]> {
    return await transaction(this.pool, async (c) => {
      const db = drizzleOn(c)
      const late = await db
        .select({ id: toolApprovals.id })
        .from(toolApprovals)
        .where(and(eq(toolApprovals.status, 'pending'), lte(toolApprovals.expiresAt, now)))
        .for('update', { skipLocked: true })
      return late.length > 0
        ? await db
            .update(toolApprovals)
            .set({ status: 'expired', decidedAt: now })
            .where(inArray(toolApprovals.id, late.map((r) => r.id)))
            .returning()
        : []
    })
  }

  // Ends the calls in progress, each written as it ended.
  async stop(): Promise<void> {
    this.stopping.abort()
    await this.idle()
  }

  async idle(): Promise<void> {
    await Promise.all(this.jobs)
  }

  // Whoever asked approves or refuses their proposal `id`. Returns it as it ended. Someone else's, or one that isn't
  // there: not found. One decided already: refused, changing nothing. One that expired: returned as it is, or refused
  // when it lost its words.
  // `texts`: the words they approve in place of the agent's, as their card showed them. Any the server would keep
  // another way: refused, still waiting.
  async decide(actorId: string, id: string, decision: 'approved' | 'refused', now = Date.now(), texts?: unknown): Promise<ToolProposalView> {
    let folders: ReadonlyMap<string, ShownFolder> | undefined
    const decided = async (c: PoolClient): Promise<Decided> => {
      await shareAdministration(c)
      const db = drizzleOn(c)
      // The conversation first and the proposal after it, as whoever deletes the request takes them: neither waits
      // for the other with what the other needs.
      const [at] = await db.select({ conversationId: toolApprovals.conversationId }).from(toolApprovals).where(and(eq(toolApprovals.id, id), eq(toolApprovals.requestedBy, actorId)))
      if (at) {
        await conversationAt(c, at.conversationId, 'FOR SHARE')
      }
      const [row] = await db.select().from(toolApprovals).where(eq(toolApprovals.id, id)).for('update')
      if (!row || row.requestedBy !== actorId) throw new Refusal(L('core.toolApprovals.notFound'))
      if (lapsed(row)) {
        return { row, events: [] }
      }
      if (row.status !== 'pending') throw new Refusal(L('core.toolApprovals.decided'))
      const edited = inTheirWords(row, decision, now, texts)
      const end = async (status: ProposalStatus, more: { args?: Proposal['args']; channelId?: string; decidedBy?: string } = {}): Promise<Row> => {
        const [ended] = await db
          .update(toolApprovals)
          .set({ status, decidedAt: now, decidedBy: more.decidedBy ?? null, channelId: more.channelId ?? null, ...(edited ? { args: edited.args } : {}), ...(more.args ? { args: more.args } : {}) })
          .where(and(eq(toolApprovals.id, id), eq(toolApprovals.status, 'pending')))
          .returning()
        return ended!
      }
      if (now >= row.expiresAt) return { row: await end('expired'), events: [] }
      const proposal = edited ?? proposalIn(row)
      const told = async (outcome: 'refused' | 'revoked' | 'changed' | 'reconnected' | 'blocked'): Promise<void> => {
        if (proposal.tool === 'service_propose') {
          await tellAction(c, { action: proposal.args, actor: actorId, agentId: row.agentId, at: now, outcome })
        }
      }
      if (decision === 'refused') {
        await told('refused')
        return { row: await end('refused', { decidedBy: actorId }), events: [] }
      }
      // Still waiting afterwards: it can be approved once agents work again, within its time.
      const revision = await refuseWhilePaused(c)
      // No call leaves a server that is stopping.
      const ruling = await rulingOn(c, row, proposal, this.stopping.signal.aborted ? { ...this.carriers, services: undefined } : this.carriers)
      if (ruling.may !== 'yes') {
        await told(ruling.may)
        return { row: await end(ruling.may, { decidedBy: actorId }), events: [] }
      }
      if (proposal.tool === 'service_propose') {
        return { row: await end('running', { decidedBy: actorId }), events: [], call: { action: proposal.args, revision } }
      }
      if (proposal.tool === 'use_network') {
        await this.o.replies?.online(c, row.replyId, ruling.asked, now)
        await tellApproved(c, row, now)
        return { row: await end('done', { decidedBy: actorId }), events: [], online: true }
      }
      // What the screen's own rule refuses (a name taken in a channel they read, a board or a memory that is full, one
      // routine too many, a wiki page or a folder that changed) leaves nothing of the attempt.
      await c.query('SAVEPOINT tool_run')
      let made: Made
      try {
        made = await make(c, row, proposal, { asked: ruling.asked, documents: this.documents, personal: ruling.personal, wiki: this.wiki }, now)
      } catch (error) {
        if (!(error instanceof Refusal)) throw error
        await c.query('ROLLBACK TO SAVEPOINT tool_run')
        return { row: await end(endedBy(error), { decidedBy: actorId }), events: [] }
      }
      await c.query('RELEASE SAVEPOINT tool_run')
      return { ...made, row: await end('done', { ...made, decidedBy: actorId }) }
    }
    const out = await transaction(this.pool, async (c) => {
      const one = await decided(c)
      folders = await foldersOf(c, actorId, [one.row])
      return one
    })
    if (out.events?.length) this.o.announce(out.events, out.channelId)
    if (out.wiki === true) {
      this.o.wikiChanged?.()
    }
    if (out.documents) {
      this.o.documentsChanged?.(out.documents)
    }
    if (out.waits !== undefined) {
      this.o.documentWaits?.(out.waits)
    }
    if (out.call) {
      this.carryOut(out.row, out.call.action, out.call.revision)
    }
    this.tell(out.row)
    if (out.online === true) {
      this.o.replies?.approved()
    }
    return proposalOfRow(out.row, now, folders)
  }

  private tell(row: Row): void {
    try {
      this.o.changed?.(row.requestedBy, row.conversationId)
    } catch {
      // Committed: the decision stands whatever a listener does.
    }
  }

  private carryOut(row: Row, action: ServiceAction, revision: number): void {
    const run = async (): Promise<void> => {
      try {
        const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(this.limits.runMs)])
        const end = (await this.o.services?.act(action, { permit: async (c) => await stillMay(c, row, revision), signal })) ?? { outcome: 'revoked' }
        await this.close(row, end, Date.now())
      } catch (error) {
        this.o.failed?.(error)
      }
    }
    const job = run()
    this.jobs.add(job)
    void job.finally(() => {
      this.jobs.delete(job)
    })
  }

  // How a call that was running ended, once.
  private async close(row: Row, end: ActionEnd, now: number): Promise<void> {
    const closed = await transaction(this.pool, async (c) => {
      const [ended] = await drizzleOn(c)
        .update(toolApprovals)
        .set({ status: end.outcome })
        .where(and(eq(toolApprovals.id, row.id), eq(toolApprovals.status, 'running')))
        .returning()
      const proposal = ended && proposalIn(ended)
      if (proposal?.tool === 'service_propose') {
        await tellAction(c, { action: proposal.args, actor: row.requestedBy, agentId: row.agentId, at: now, ...end })
      }
      return ended
    })
    if (closed) {
      this.tell(closed)
    }
  }
}
