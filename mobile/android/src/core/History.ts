import { MessageIndex } from './MessageIndex'
import { type Conversation, type JSON, Message, type Snapshot, at, num, obj } from './Models'

/** A page of older messages on its way. `asked` is when it was asked for: what happened since is newer than it. */
export interface OlderPage {
  readonly conversationId: string
  readonly before: number
  readonly asked: number
  /** Back to this message, for a page already here that is read again. */
  readonly through?: string
}

/** Older servers omit some fields. A paged response must have the same message fields the web client requires. */
function validRow(row: JSON): boolean {
  const o = obj(row)
  const author = obj(at(o, 'author'))
  const kind = at(author, 'kind')
  return typeof at(o, 'text') === 'string' && Number.isSafeInteger(at(o, 'at')) &&
    (kind === 'system' || ((kind === 'person' || kind === 'agent' || kind === 'routine') && typeof at(author, 'id') === 'string'))
}

/** One logical page or thread can take several answers. Nothing is joined or advances the boundary until all arrive. */
export async function readHistory(
  page: OlderPage | { conversationId: string; asked: number; rootId: string },
  paged: boolean,
  current: () => boolean,
  ask: (cursor: Record<string, JSON>) => Promise<JSON>,
): Promise<{ messages: Message[]; since: number | null }> {
  const thread = 'rootId' in page
  const messages: Message[] = []
  const seen = new Set<string>()
  let cursor = ''
  // Even at one message per part, allow the root and 100,000 replies. A server that never stops cannot keep us here.
  while (seen.size < 100_001) {
    if (!current()) throw new Error('Stale history')
    const raw = await ask(paged ? { cursor } : {})
    if (!current()) throw new Error('Stale history')
    // A legacy thread is a whole answer. It cannot finish a paginated read.
    const legacy = thread && !cursor && Array.isArray(raw)
    const part = obj(raw)
    const rows = legacy ? raw : at(part, 'messages')
    const next = at(part, 'next')
    const since = num(at(part, 'since')) ?? null
    if (!Array.isArray(rows) || (cursor && !rows.length)) throw new Error('Invalid history')
    const far = at(part, 'far')
    if (far !== undefined && (far !== true || thread || cursor || rows.length || since !== page.before)) throw new Error('Invalid history')
    if (!thread && (paged || at(part, 'since') !== undefined) && !Number.isSafeInteger(since)) throw new Error('Invalid boundary')
    for (const row of rows) {
      if (paged && !validRow(row)) throw new Error('Invalid message')
      const message = Message.decode(row)
      if (!message.id || message.conversationId !== page.conversationId) throw new Error('Invalid message')
      messages.push(message)
    }
    if (next === undefined) return { messages, since }
    if (!paged || !rows.length || typeof next !== 'string' || !next || next.length > 1000 || seen.has(next)) throw new Error('Invalid continuation')
    seen.add(next)
    cursor = next
  }
  throw new Error('Too many history pages')
}

/**
 * How many messages from before a whole state a conversation not open in any tab keeps, replies too: keeping them is
 * reading them again, with every new line, on mobile data. With more, all of them go, and come again when they are
 * scrolled to. One open in a tab loses none, also under another screen: its screen is alive, with the place and the
 * thread it was showing.
 */
const MOST_KEPT = 1000

/** From one moment to another, the conversation is here without holes. */
interface Reach { readonly from: number; readonly to: number }

/** Pages without holes between them, to read again from the last message back to the first (`through`). */
interface Stretch { before: number; readonly from: number; readonly through: string; readonly ids: Set<string>; putOff: boolean }

/**
 * What stayed of a conversation, and is still to read again: by stretches, and by threads that are here on their own,
 * with nothing of what was said around them. Read as one, all that lies between them would come too.
 */
interface Kept { stretches: Stretch[]; readonly threads: Map<string, Set<string>> }

/** The same reaches, with the ones that touch as one. */
const joined = (reaches: readonly Reach[]): Reach[] => {
  const all: Reach[] = []
  for (const next of [...reaches].sort((a, b) => a.from - b.from)) {
    const last = all.at(-1)
    if (last !== undefined && next.from <= last.to) all[all.length - 1] = { from: last.from, to: Math.max(last.to, next.to) }
    else all.push(next)
  }
  return all
}

/**
 * The messages this person may read, and how far back each conversation goes here. What was asked for before a
 * conversation went, or before a message changed, may come after it: it never undoes either (store.ts loadOlder).
 */
export class History {
  private index = new MessageIndex()
  /** From when each conversation is here without holes. */
  private cursors = new Map<string, number>()
  private complete = new Set<string>()
  // One clock for all of it, and it never starts over: a read from another session would pass for a later one.
  private clock = 0
  private opened = 0
  /** When this person last lost each conversation, also one that came back. */
  private readonly left = new Map<string, number>()
  private readonly out = new Set<string>()
  private readonly direct = new Set<string>()
  /** The pages and threads from before the snapshot that stayed: what changed in them while there was no line, nothing else says. */
  private readonly kept = new Map<string, Kept>()
  /** Where each conversation was without holes before the snapshot, which may not meet where it starts now. */
  private reaches = new Map<string, Reach[]>()
  /** What came or changed since the snapshot, here or not. Null: deleted for good. */
  private readonly changes = new Map<string, { readonly at: number; readonly message: Message | null }>()
  /** The latest summary of each thread since the snapshot, its first message here or not. */
  private readonly summaries = new Map<string, { readonly at: number; readonly text: string; readonly written: number }>()
  private floor = 0

  get messages(): ReadonlyMap<string, Message> { return this.index.messages }
  /** Read what is here; it changes only through this. */
  get here(): Omit<MessageIndex, 'put' | 'remove'> { return this.index }
  /** Conversations whose whole history is here (the snapshot brings only the latest). */
  get whole(): ReadonlySet<string> { return this.complete }

  /** This person lost it, and it hasn't come back. */
  gone(conversationId: string | null): boolean { return conversationId !== null && this.out.has(conversationId) }

  /** Nothing here, and nothing on its way counts. */
  clear(): void {
    this.index = new MessageIndex()
    this.cursors = new Map()
    this.complete = new Set()
    this.kept.clear()
    this.reaches.clear()
    this.forgetNews(Number.POSITIVE_INFINITY)
    this.out.clear()
    this.floor = 0
    this.opened = ++this.clock
  }

  /** The copy kept on the phone, until the snapshot comes. */
  restore(messages: readonly Message[]): void { this.index = new MessageIndex(new Map(messages.map((m) => [m.id, m]))) }

  /** Taken when a snapshot is asked for; `open` gives it back with the answer. */
  asking(): number { return ++this.clock }

  /**
   * The snapshot takes the place of what is here. `keep`: what is here came from the server too, and the pages before
   * the snapshot's stay, but for the ones of a conversation with too many and not `openInTabs`. A conversation lost
   * while it was on its way stays out.
   */
  open(snap: Snapshot, asked: number, keep: boolean, openInTabs: ReadonlySet<string> = new Set()): void {
    this.forgetNews(asked)
    this.opened = ++this.clock
    this.floor = snap.summaryFloor
    for (const c of snap.conversations) {
      if (!this.left.has(c.id)) this.out.delete(c.id) // lost before this was asked for: it is this person's again
      this.name(c)
    }
    const fresh = new Map<string, Message>()
    for (const old of snap.messages) {
      const m = this.asNow(old, asked)
      if (m !== null && !this.gone(m.conversationId)) fresh.set(m.id, this.visible(m))
    }
    // Only the continuous window is a cursor. Older active threads are outliers.
    const bounds = new Map(Object.entries(snap.since ?? {}))
    if (!snap.since) for (const m of snap.messages) bounds.set(m.conversationId, Math.min(bounds.get(m.conversationId) ?? Infinity, m.at))
    for (const id of this.out) bounds.delete(id)
    const before = new Map<string, Message[]>()
    if (keep) for (const m of this.messages.values()) {
      if (fresh.has(m.id) || m.at >= (bounds.get(m.conversationId) ?? -Infinity)) continue
      const there = before.get(m.conversationId)
      if (there === undefined) before.set(m.conversationId, [m])
      else there.push(m)
    }
    const dropped = new Set([...before].filter(([chat, there]) => there.length > MOST_KEPT && !openInTabs.has(chat)).map(([chat]) => chat))
    this.kept.clear()
    const reaches = new Map<string, Reach[]>()
    for (const [chat, there] of before) {
      if (dropped.has(chat)) continue
      for (const m of there) fresh.set(m.id, this.visible(m))
      const start = this.complete.has(chat) ? 0 : (this.cursors.get(chat) ?? 0)
      const again = this.toReadAgain(there, joined([...(this.reaches.get(chat) ?? []), { from: start, to: Infinity }]), fresh)
      this.kept.set(chat, again.kept)
      reaches.set(chat, again.reaches)
    }
    this.reaches = reaches
    const complete = new Set(snap.since ? snap.conversations.map((c) => c.id).filter((id) => !bounds.has(id) && !this.gone(id)) : [])
    // Preserve previously loaded pages only with evidence that both continuous windows overlap.
    if (keep && snap.since) for (const m of snap.messages) {
      const chat = m.conversationId
      const start = bounds.get(chat)
      if (start == null || m.at < start || !this.messages.has(m.id) || dropped.has(chat)) continue
      const prior = this.cursors.get(chat)
      if (this.complete.has(chat)) complete.add(chat)
      else if (prior != null && m.at >= prior) bounds.set(chat, Math.min(start, prior))
    }
    this.cursors = bounds
    this.complete = complete
    this.index = new MessageIndex(fresh)
  }

  /** A page is of messages outside threads, each with its thread: where the thread starts says where a reply is. */
  private toReadAgain(stayed: readonly Message[], reaches: readonly Reach[], here: ReadonlyMap<string, Message>): { kept: Kept; reaches: Reach[] } {
    const threads = new Map<string, Set<string>>()
    const found = reaches.map((): Stretch | null => null)
    for (const m of stayed) {
      const start = m.threadId === null ? m : here.get(m.threadId)
      const i = start === undefined ? -1 : reaches.findIndex((reach) => reach.from <= start.at && start.at <= reach.to)
      if (start === undefined || i < 0) {
        const root = m.threadId ?? m.id
        threads.set(root, (threads.get(root) ?? new Set()).add(m.id))
        continue
      }
      const last = found[i] ?? null
      const first = last !== null && last.from <= start.at ? last : { from: start.at, through: start.id }
      found[i] = {
        putOff: false, from: first.from, through: first.through,
        before: Math.max(last?.before ?? 0, start.at + 1), ids: (last?.ids ?? new Set<string>()).add(m.id),
      }
    }
    return {
      kept: { stretches: found.filter((s) => s !== null), threads },
      reaches: found.flatMap((s, i) => (s === null ? [] : [{ from: reaches[i]!.from, to: s.before - 1 }])),
    }
  }

  private forgetNews(before: number): void {
    for (const [id, at] of this.left) if (at < before) this.left.delete(id)
    for (const [id, change] of this.changes) if (change.at < before) this.changes.delete(id)
    for (const [id, summary] of this.summaries) if (summary.at < before) this.summaries.delete(id)
    this.direct.clear()
  }

  private name(c: Conversation): void {
    if (c.isChannel) this.direct.delete(c.id)
    else this.direct.add(c.id)
  }

  /** News of a conversation: one that was lost is this person's again, from here on. */
  told(c: Conversation): void {
    this.out.delete(c.id)
    this.name(c)
  }

  /** This person lost it. Returns the messages that went with it. */
  leave(conversationId: string): ReadonlySet<string> {
    this.left.set(conversationId, ++this.clock)
    this.out.add(conversationId)
    this.cursors.delete(conversationId)
    this.complete.delete(conversationId)
    this.kept.delete(conversationId)
    this.reaches.delete(conversationId)
    for (const [id, change] of this.changes) if (change.message?.conversationId === conversationId) this.changes.delete(id)
    const lost = [...this.messages.values()].filter((m) => m.conversationId === conversationId).map((m) => m.id)
    this.index.remove(lost)
    return new Set(lost)
  }

  /** A message came. */
  heard(m: Message): void {
    if (this.gone(m.conversationId)) return
    this.changes.set(m.id, { at: ++this.clock, message: m })
    this.index.put(this.visible(m))
  }

  /** A message changed. One from further back comes changed with its page. True when it is here. */
  changed(m: Message): boolean {
    if (this.gone(m.conversationId)) return false
    this.changes.set(m.id, { at: ++this.clock, message: m })
    this.summaries.delete(m.id) // it comes with the one it has now, or without one that was undone
    if (!this.messages.has(m.id)) return false
    this.index.put(this.visible(m))
    return true
  }

  /** Deleted for good. */
  removed(ids: readonly string[]): void {
    const at = ++this.clock
    for (const id of ids) this.changes.set(id, { at, message: null })
    this.index.remove(ids)
  }

  /** A thread's summary, newer than the one here. True when it changed something. */
  summed(rootId: string, text: string, at: number): boolean {
    this.summaries.set(rootId, { at: ++this.clock, text, written: at })
    const root = this.messages.get(rootId)
    if (!root || at <= root.threadSummaryAt || this.hidesSummary(root)) return false
    this.index.put(root.copy({ threadSummary: text, threadSummaryAt: at }))
    return true
  }

  /**
   * To ask for the page before what is here: from the end, whatever this phone's clock says, when nothing is. Null: the
   * whole conversation is here.
   */
  older(conversationId: string): OlderPage | null {
    if (this.complete.has(conversationId)) return null
    return { conversationId, before: this.cursors.get(conversationId) ?? Number.MAX_SAFE_INTEGER, asked: ++this.clock }
  }

  /** The page still counts: this person didn't lose the conversation since, even for a moment, and no snapshot came. */
  counts(page: Pick<OlderPage, 'asked' | 'conversationId'>): boolean {
    return page.asked > Math.max(this.opened, this.left.get(page.conversationId) ?? 0)
  }

  /** The page came. `since`: from when the server has more, 0 for none. Throws when it doesn't go further back. */
  join(page: OlderPage, messages: readonly Message[], since: number | null): void {
    const next = since ?? (messages.length > 0 ? messages.reduce((a, m) => Math.min(a, m.at), page.before) : 0)
    if (next !== 0 && next >= page.before) throw new Error('Invalid cursor')
    if (next === 0) this.complete.add(page.conversationId)
    else this.cursors.set(page.conversationId, next)
    this.settle(page, messages, since)
  }

  /**
   * A thread as the server has it, asked for on its own. Without its first message, that one was deleted for good, or is
   * not this person's to read, and leaves this phone too. True when it is here.
   */
  joinThread(conversationId: string, rootId: string, asked: number, messages: readonly Message[]): boolean {
    const there = new Set(messages.map((m) => m.id))
    const known: string[] = []
    const lost: string[] = []
    for (const id of this.doubtful(conversationId)) {
      if (there.has(id)) known.push(id)
      else if (this.messages.get(id)?.threadId === rootId) {
        known.push(id)
        if ((this.changes.get(id)?.at ?? 0) <= asked) lost.push(id)
      }
    }
    for (const old of messages) {
      const m = old.conversationId === conversationId ? this.asNow(old, asked) : null
      if (m !== null) this.index.put(this.visible(m))
    }
    this.index.remove(lost)
    this.sureOf(conversationId, [rootId, ...known])
    if (!there.has(rootId) && (this.changes.get(rootId)?.at ?? 0) <= asked) this.removed([rootId])
    return this.messages.has(rootId)
  }

  /** What stayed of a conversation from before the snapshot, and wasn't read again yet. */
  private doubtful(conversationId: string): string[] {
    const kept = this.kept.get(conversationId)
    return kept === undefined ? [] : [...kept.stretches.map((s) => s.ids), ...kept.threads.values()].flatMap((ids) => [...ids])
  }

  /** These are as the server has them: what has nothing else in doubt isn't read again. */
  private sureOf(conversationId: string, ids: readonly string[]): void {
    const kept = this.kept.get(conversationId)
    if (kept === undefined) return
    for (const id of ids) {
      for (const stretch of kept.stretches) stretch.ids.delete(id)
      for (const thread of kept.threads.values()) thread.delete(id)
    }
    kept.stretches = kept.stretches.filter((s) => s.ids.size > 0)
    for (const [root, left] of kept.threads) if (left.size === 0) kept.threads.delete(root)
    if (kept.stretches.length === 0 && kept.threads.size === 0) this.kept.delete(conversationId)
  }

  /** It is here, and as the server has it: not from a page still to be read again. */
  sure(id: string): boolean {
    const m = this.messages.get(id)
    return m !== undefined && !this.doubtful(m.conversationId).includes(id)
  }

  /** The conversations with something from before the snapshot, still to read again. */
  get stale(): string[] { return [...this.kept.keys()] }

  /** To read a stretch of pages again, from its last one. Null: none is left, but for the ones put off. */
  again(conversationId: string): OlderPage | null {
    const next = this.kept.get(conversationId)?.stretches.find((s) => !s.putOff)
    return next === undefined ? null : { conversationId, before: next.before, asked: ++this.clock, through: next.through }
  }

  /** The server didn't say: this stretch waits for the next snapshot, and holds no other. */
  putOff(page: OlderPage): void {
    const stretch = this.stretch(page)
    if (stretch !== undefined) stretch.putOff = true
  }

  /** The threads here on their own, still to read again: each is asked for by itself (joinThread). */
  alone(conversationId: string): string[] { return [...(this.kept.get(conversationId)?.threads.keys() ?? [])] }

  /**
   * What is there now takes the place of what was. Where the conversation starts here doesn't change, and nothing comes
   * from further back than the stretch: it would be here with a hole after it. Throws as `join`.
   */
  renew(page: OlderPage, messages: readonly Message[], since: number | null): void {
    if (since === null || since >= page.before) throw new Error('Invalid cursor')
    const from = this.stretch(page)?.from ?? Infinity
    const starts = new Map(messages.map((m) => [m.id, m]))
    // Without the message it was to go back to, deleted meanwhile, the server brings only one more page.
    this.settle(page, messages.filter((m) => {
      const start = (m.threadId !== null && starts.get(m.threadId)) || m
      return start.at >= from || this.messages.has(start.id)
    }), since)
    const left = this.stretch(page)
    if (left === undefined) return
    if (since > left.from) left.before = since
    else this.sureOf(page.conversationId, [...left.ids])
  }

  private stretch(page: OlderPage): Stretch | undefined {
    return this.kept.get(page.conversationId)?.stretches.find((s) => s.through === page.through)
  }

  /**
   * A page as the server has it, back to `since`, but for what changed since it was asked for. What stayed from before
   * the snapshot and isn't there was deleted for good; a thread whose first message isn't here is in no page that can be told.
   * At `since` itself a server may leave out messages of that same moment, but a thread that came, came whole.
   */
  private settle(page: OlderPage, messages: readonly Message[], since: number | null): void {
    const there = new Set(messages.map((m) => m.id))
    const known: string[] = []
    const lost: string[] = []
    for (const id of this.doubtful(page.conversationId)) {
      const m = this.messages.get(id)
      if (m === undefined || there.has(id) || (this.changes.get(id)?.at ?? 0) > page.asked) {
        known.push(id)
        continue
      }
      const start = m.threadId === null ? m : this.messages.get(m.threadId)
      if (since !== null && start !== undefined && start.at < page.before && (since === 0 || start.at > since || there.has(start.id))) lost.push(id)
    }
    for (const old of messages) {
      const m = this.asNow(old, page.asked)
      if (m !== null) this.index.put(this.visible(m))
    }
    this.index.remove(lost)
    this.sureOf(page.conversationId, [...known, ...lost])
  }

  /** One that was read, with what changed since it was asked for. Null: deleted for good. */
  private asNow(read: Message, asked: number): Message | null {
    const change = this.changes.get(read.id)
    const m = change !== undefined && change.at > asked ? change.message : read
    const summary = this.summaries.get(read.id)
    if (m === null || summary === undefined || summary.at <= asked || summary.written <= m.threadSummaryAt) return m
    return m.copy({ threadSummary: summary.text, threadSummaryAt: summary.written })
  }

  /** People came in: what a channel's threads covered before then is not said (store.ts visibleSummary). */
  invited(floor: number): void {
    this.floor = floor
    for (const m of [...this.messages.values()]) if (m.threadSummary !== null) this.index.put(this.visible(m))
  }

  /** From before people came in: its thread's summary is for no one to read. */
  hidesSummary(m: Message): boolean { return m.at < this.floor && !this.direct.has(m.conversationId) }

  private visible(m: Message): Message {
    return m.threadSummary !== null && this.hidesSummary(m) ? m.copy({ threadSummary: null, threadSummaryAt: 0 }) : m
  }
}
