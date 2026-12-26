import { refused } from './InviteDesk'
import { Decodable, type JSON, keyed, listOf } from './Models'
import { briefOf } from './Proposals'
import { Reread } from './Reread'
import { Turns } from './Turns'

/** What the server takes of a memory's words (src/shared/agent-memories.ts AGENT_MEMORY_LIMITS.text). */
export const AGENT_MEMORY_LIMIT = 500

/** All that the server may change in a memory's words: spaces, breaks and what nobody sees. */
const TIDIED = /[\s\p{C}\p{Default_Ignorable_Code_Point}\u2800\uFFFC\u{1D159}]/gu

/** Whether these are the same words, whatever the server tidied in them: test/mobile-memory-text.test.ts, at the root, holds it to that. */
export function sameWords(one: string, other: string): boolean {
  return one.replace(TIDIED, '') === other.replace(TIDIED, '')
}

/** What an agent keeps of a conversation this person reads (src/shared/agent-memories.ts AgentMemoryView). */
export class AgentMemory {
  private constructor(
    readonly id: string,
    readonly agentId: string,
    /** Where it was said, and the only place where it is used. */
    readonly conversationId: string,
    readonly text: string,
    /** Whether someone changed it since it was approved. */
    readonly edited: boolean,
    /** Who changed it last, or who approved it, and when. */
    readonly by: string,
    readonly at: number,
    /** The agent goes by it: everyone who reads the conversation now could read it then. */
    readonly used: boolean,
    /** This person may change it or delete it. The server says so of each one. */
    readonly canEdit: boolean,
  ) {}

  /** Its words on one line, to tell it from another by ear. */
  get brief(): string {
    return briefOf(this.text)
  }

  /** As the server has it once this person saved these words: in use again, for whoever reads the conversation now. */
  saved(text: string, you: string | null): AgentMemory {
    return new AgentMemory(this.id, this.agentId, this.conversationId, text, true, you ?? this.by, Date.now(), true, this.canEdit)
  }

  static decode(json: JSON): AgentMemory {
    const c = keyed(json)
    const editedBy = c.str('editedBy')
    return new AgentMemory(
      c.need('id', Decodable.string),
      c.str('agentId', ''),
      c.str('conversationId', ''),
      c.str('text', ''),
      editedBy !== null,
      editedBy ?? c.str('keptBy', ''),
      c.dbl('editedAt') ?? c.dbl('keptAt', 0),
      c.bool('used', true),
      c.bool('canEdit', false),
    )
  }
}

export interface AgentMemoryList {
  readonly memories: readonly AgentMemory[]
  /** There are older ones than these. */
  readonly more: boolean
}

function decodeList(json: JSON): AgentMemoryList {
  const c = keyed(json)
  return { memories: c.need('memories', listOf(AgentMemory)), more: c.bool('more', false) }
}

export interface MemoryServer {
  /** The person this phone is. */
  readonly you: string | null
  request(method: string, params?: Record<string, JSON>): Promise<JSON | null>
  agent(id: string): unknown
  conversation(id: string): unknown
}

/** Which refusal of the server's it is, by its code: its words change with the language. */
const refusedAs = (e: unknown, code: string): boolean => refused(e) && e instanceof Error && 'code' in e && e.code === code

/** What a change does once the server took it, and whether it did when its answer never came. */
interface Change {
  readonly open: 'editing' | 'removing'
  readonly ask: () => Promise<unknown>
  readonly done: (all: readonly AgentMemory[]) => readonly AgentMemory[]
  readonly landed: (now: AgentMemory | undefined, list: AgentMemoryList) => boolean
}

/**
 * The memories a screen shows, of every agent or of one: read from the server, changed there and read again. Kept only
 * while the screen is open, never on the phone's disk.
 */
export class MemoryShelf {
  /** How long a change that someone else got ahead of holds its turn, in milliseconds: a second tap isn't for words nobody read. */
  static readonly BEAT = 500

  /** Null until the first read. */
  list: AgentMemoryList | null = null
  /** The last read didn't come: what shows may be old. */
  failed = false
  private readonly turns = new Turns()
  private reads = new Reread()
  private open: { readonly editing?: AgentMemory; readonly removing?: AgentMemory; readonly changed?: true; readonly gone?: true } = {}
  private reading = Promise.resolve()
  private version = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly server: MemoryServer, private readonly agentId: string | null = null) {}

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l)
    return () => { this.listeners.delete(l) }
  }
  getVersion = (): number => this.version
  private changed(): void {
    this.version++
    for (const l of [...this.listeners]) l()
  }

  /** That one has a change on its way. */
  busy(id: string): boolean {
    return this.turns.has(id)
  }

  /** The one whose words are being changed. */
  get editing(): AgentMemory | null {
    const { editing, gone } = this.open
    return editing === undefined || (gone && !this.sees(editing)) ? null : editing
  }
  set editing(memory: AgentMemory | null) {
    this.open = memory === null ? {} : { editing: memory }
    this.changed()
  }

  /** The one asked about before it goes for good. */
  get removing(): AgentMemory | null { return this.open.removing ?? null }
  set removing(memory: AgentMemory | null) {
    this.open = memory === null ? {} : { removing: memory }
    this.changed()
  }

  /**
   * The one open was changed since this person read it, and nothing was done: `editing`, or `removing`, is
   * how it is now, and what is asked of it next goes over those words.
   */
  get changedSince(): boolean { return this.open.changed === true }
  /** …by this same person: here, in a change whose answer was lost, or on another device. */
  get changedByYou(): boolean { return this.changedSince && (this.editing ?? this.removing)?.by === this.server.you }

  /**
   * The one being changed was deleted: what was typed is only there to be copied. The server says the same of what this
   * person may not see any more, so it stays open only while they see its agent and its conversation.
   */
  get gone(): boolean { return this.editing !== null && this.open.gone === true }
  private sees(m: AgentMemory): boolean {
    return this.server.agent(m.agentId) !== null && this.server.conversation(m.conversationId) !== null
  }

  /** This phone was signed out: nothing read stays, nor comes in with an answer still on its way. */
  forget(): void {
    this.reads = new Reread()
    this.list = null
    this.failed = false
    this.open = {}
    this.changed()
  }

  /** This person reads that conversation no more: what is from there goes at once, and the server says what is left. */
  left(conversationId: string): Promise<void> {
    const kept = (m: AgentMemory | undefined): boolean => m?.conversationId !== conversationId
    if (!kept(this.open.editing ?? this.open.removing)) this.open = {}
    if (this.list !== null) this.list = { ...this.list, memories: this.list.memories.filter(kept) }
    this.changed()
    this.reads.told()
    return this.load()
  }

  /** Read from the server: over when nothing is left to read, for everyone who asked meanwhile. */
  load(): Promise<void> {
    if (this.reads.ask()) this.reading = this.read()
    return this.reading
  }

  private async read(): Promise<void> {
    const { reads } = this
    let list: AgentMemoryList | null
    try {
      list = decodeList(await this.server.request('agentMemories', { agentId: this.agentId }))
    } catch {
      list = null
    }
    if (reads !== this.reads) return
    const { keep, again } = reads.ended()
    if (keep && list !== null) {
      this.list = list
      this.compare(list)
    }
    if (!again) this.failed = list === null
    this.changed()
    if (again && reads.ask()) await this.read()
  }

  /** Whether the one open is still in the list just read. Past the end of a list cut short, it may be. */
  private compare(list: AgentMemoryList): void {
    const { editing, removing, gone } = this.open
    const open = editing ?? removing
    if (open === undefined) return
    if (this.now(open) !== undefined) {
      if (gone) this.open = { editing }
    } else if (!this.sees(open)) this.open = {}
    else if (editing !== undefined && !list.more) this.open = { editing, gone: true }
  }

  /** The server has it no more, nor does the list, even if it can't be read again. */
  private lose(id: string): void {
    if (this.list !== null) this.list = { ...this.list, memories: this.list.memories.filter((m) => m.id !== id) }
    const { editing } = this.open
    if (editing?.id === id) this.open = { editing, gone: true }
  }

  /** New words for it: from then on it is for whoever reads the conversation now. */
  edit(memory: AgentMemory, text: string): Promise<boolean> {
    return this.change(memory, {
      open: 'editing',
      ask: () => this.server.request('editAgentMemory', { id: memory.id, text, was: memory.text }),
      done: (all) => all.map((m) => (m.id === memory.id ? m.saved(text, this.server.you) : m)),
      // Someone else's change is never this one, even with the same words, nor is what was there before: only a space may differ.
      landed: (now) => now !== undefined && now.at !== memory.at && sameWords(now.text, text) && now.by === this.server.you && now.used,
    })
  }

  /** Gone for good. One that was gone already is no refusal. */
  remove(memory: AgentMemory): Promise<boolean> {
    return this.change(memory, {
      open: 'removing',
      ask: () => this.server.request('removeAgentMemory', { id: memory.id, was: memory.text }).catch((e: unknown) => {
        if (!refusedAs(e, 'not-found')) throw e
      }),
      done: (all) => all.filter((m) => m.id !== memory.id),
      landed: (now, list) => now === undefined && !list.more,
    })
  }

  /**
   * True once it is so. False when that one has a change on its way already, or when someone else changed it first
   * (`changedSince`) or deleted the one being edited (`gone`). What the server refused, or a lost answer, is thrown.
   * Whatever came of it, the list is read again before it lets go.
   */
  private async change(memory: AgentMemory, change: Change): Promise<boolean> {
    try {
      const went = await this.turns.run(memory.id, async () => {
        const { reads } = this
        this.changed()
        let failed: { readonly why: unknown } | null = null
        try {
          await change.ask()
          if (this.list !== null) this.list = { ...this.list, memories: change.done(this.list.memories) }
        } catch (why) {
          failed = { why }
        }
        if (reads === this.reads) {
          reads.told()
          if (refusedAs(failed?.why, 'not-found')) this.lose(memory.id)
          await this.load()
        }
        return failed === null || (await this.ended(memory, change, failed.why, reads))
      })
      return went === true
    } finally {
      this.changed()
    }
  }

  /** What came of a change that failed with `why`, by the list read after it. */
  private async ended(memory: AgentMemory, { open, landed }: Change, why: unknown, reads: Reread): Promise<boolean> {
    // Signed out meanwhile: whoever comes after hears nothing of it.
    if (reads !== this.reads) return false
    if (open === 'editing' && this.open.gone && this.open.editing?.id === memory.id) return false
    if (this.failed || this.list === null) throw why
    // No answer, or a server that failed midway: it may have been done, and the list says so.
    if (!refused(why) || refusedAs(why, 'failed')) {
      if (landed(this.now(memory), this.list)) return true
      throw why
    }
    if (!refusedAs(why, 'changed')) throw why
    const rest = (): Promise<void> => new Promise((over) => { setTimeout(over, MemoryShelf.BEAT) })
    // The question holds nothing back once it is on screen: it comes only after the rest, and the form's words before it.
    if (open === 'removing') await rest()
    if (reads !== this.reads) return false
    // Read only now: this person may have lost the conversation, or opened something else.
    const now = this.now(memory)
    const mine = open === 'editing' ? this.open.editing?.id === memory.id : this.editing === null && this.removing === null
    if (now === undefined || !mine) throw why
    this.open = { [open]: now, changed: true }
    this.changed()
    if (open === 'editing') await rest()
    return false
  }

  private now({ id }: AgentMemory): AgentMemory | undefined {
    return this.list?.memories.find((m) => m.id === id)
  }
}
