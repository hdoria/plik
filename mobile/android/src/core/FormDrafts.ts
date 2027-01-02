import { type InviteLine, refused, refusedAs } from './InviteDesk'
import { deepEqual, randomUUID } from './Models'
import type { RoutineFields } from './RoutineForm'

const WEEK = 7 * 24 * 60 * 60 * 1000
const dated = /^form1:(\d{13}):[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

export interface SkillWords {
  kind: 'skill'
  name: string
  body: string
  description: string
  agents: string[]
}
export interface RoutineWords extends Omit<RoutineFields, 'days'> {
  kind: 'routine'
  days: number[]
}
type Words = RoutineWords | SkillWords
type Kind = Words['kind']
export type Intent = 'save' | 'check' | 'retry' | 'another'
export type Result = 'denied' | 'refused' | 'found' | 'unknown' | 'detached'

export function decision(result: 'denied', changed: boolean, protectedWindow: boolean): 'clear'
export function decision(result: 'found', changed: boolean, protectedWindow: boolean): 'edit' | 'done'
export function decision(result: Result, changed: boolean, protectedWindow: boolean): 'clear' | 'fresh' | 'edit' | 'done' | 'notify' | 'retry' | 'confirm'
export function decision(result: Result, changed: boolean, protectedWindow: boolean) {
  switch (result) {
    case 'denied': return 'clear'
    case 'refused': return 'fresh'
    case 'found': return changed ? 'edit' : 'done'
    case 'detached': return 'notify'
    case 'unknown': return !changed && protectedWindow ? 'retry' : 'confirm'
  }
}

export interface DraftStorage {
  read(): string | null
  write(text: string): void
  expired?(): readonly string[]
  expire?(id: string): void
  invalidated?(): readonly string[]
  legacyIds?(count: number): readonly string[]
  invalidate(removed?: readonly string[]): void
}
export interface DraftServer extends InviteLine {
  serves(...need: string[]): boolean
}
interface Reference {
  localId: string
  kind: Kind
  clientId: string
  since: number
}
interface Attempt {
  localId: string
  sent: Words
  current: Words
  target: string | null
  clientId: string | null
  since: number
  expired?: boolean
  // A recovered original awaiting a deliberate edit has no unanswered write of its own.
  pending: boolean
  identified: string | null
  revision: number
  conversation: string
  offset: number
  phone: number
  conflict: boolean
  base: RoutineWords | null
}
const key = (kind: Kind, id: string | null) => JSON.stringify([kind, id])
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const integer = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x)
const identifier = (x: unknown): x is string => typeof x === 'string' && x.length > 0
const validId = (x: unknown): x is string => identifier(x) && (uuid.test(x) || dated.test(x))

// Select fields on the way in and out. In particular, never serialize a Routine, trigger or raw RPC parameters.
function words(x: unknown): Words | null {
  if (!record(x)) return null
  const { kind, name, description, body, agents, agentId, place, prompt, model, enabled, once, time, days } = x
  if (typeof name !== 'string') return null
  if (kind === 'skill' && typeof description === 'string' && typeof body === 'string' && Array.isArray(agents) && agents.every(identifier))
    return { kind, name, description, body, agents }
  if (kind !== 'routine' || typeof agentId !== 'string' || typeof place !== 'string' || typeof prompt !== 'string' ||
      !(model === null || typeof model === 'string') || typeof enabled !== 'boolean' || typeof once !== 'boolean' ||
      !integer(time) || time < 0 || time >= 1440 || !Array.isArray(days) || !days.every(d => integer(d) && d >= 0 && d < 7)) return null
  return { kind, name, agentId, place, prompt, model, enabled, once, time, days }
}

function decode(x: unknown): Attempt | null {
  if (!record(x)) return null
  const localId = x.localId
  if (typeof localId !== 'string' || !uuid.test(localId)) return null
  const { target, clientId, since, pending, identified, revision, conversation, offset, phone, conflict } = x
  const sent = words(x.sent), current = words(x.current), base = words(x.base)
  if (!sent || !current || sent.kind !== current.kind || (x.base !== null && base?.kind !== 'routine') ||
      (target !== null && !identifier(target)) || (clientId !== null && !validId(clientId)) ||
      (target === null ? !clientId || !pending : clientId !== null) ||
      (identified !== null && !identifier(identified)) || !integer(since) || typeof pending !== 'boolean' || !integer(revision) || typeof conversation !== 'string' ||
      !integer(offset) || !integer(phone) || typeof conflict !== 'boolean') return null
  return { localId, sent, current, target, clientId, since, pending, identified, revision, conversation, offset, phone, conflict, expired: x.expired === true, base: base?.kind === 'routine' ? base : null }
}

// Looking up a receipt is read-only. Count its retention on the phone even if its clock
// is behind the server. A repeat write also needs the server-issued date to be in range.
function keepReference(since: number): boolean {
  const elapsed = Date.now() - since
  return since > 0 && elapsed >= 0 && elapsed < WEEK
}

function protectedWindow(clientId: string, since: number): boolean {
  const now = Date.now()
  const issued = Number(dated.exec(clientId)?.[1] ?? since)
  return now >= since && now >= issued && now - Math.min(since, issued) < WEEK
}

interface Access {
  (kind: Kind, target: string | null, draft?: Attempt): boolean | 'checking'
}

/** One session, opened only by a fresh snapshot. Each form holds a lease invalidated on access loss. */
export class FormDrafts {
  private readonly entries = new Map<string, Attempt>()
  private detached = new Map<string, Reference>()
  private stored = new Set<string>()
  private readonly checking = new Set<Reference>()
  private scope: string | null = null
  private epoch = 0
  private readonly permissions = { skill: 0, routine: 0 }
  private readonly versions = new Map<string, number>()
  readonly notices: { kind: Kind; id: string }[] = []

  constructor(
    readonly server: DraftServer,
    private readonly storage?: DraftStorage,
    private readonly changed: () => void = () => {},
    private readonly problem: () => void = () => {},
    private readonly allows: Access = () => true,
  ) {}

  open(scope: string): void {
    if (this.scope !== null && this.scope !== scope) this.clear()
    let prune = false
    if (this.scope === null) {
      let text: string | null | undefined
      let removed: Set<string>
      let expired: Set<string>
      try {
        expired = new Set(this.storage?.expired?.())
        removed = new Set(this.storage?.invalidated?.())
        text = this.storage?.read()
      }
      catch {
        if (this.allows('routine', null) === true || this.allows('skill', null) === true) this.problem()
        return
      }
      this.scope = scope
      this.stored.clear()
      try {
        const data: unknown = JSON.parse(text || 'null')
        if (record(data) && data.scope === scope && Array.isArray(data.entries) && Array.isArray(data.references)) {
          const older = [...data.entries, ...data.references].filter((value: unknown) => record(value) && value.localId === undefined)
          if (older.length) {
            try {
              const ids = this.storage?.legacyIds?.(older.length) ?? older.map(() => randomUUID())
              older.forEach((value: Record<string, unknown>, i) => { value.localId = ids[i] })
              prune = true
            } catch {
              // If the temporary ids cannot be read safely, leave the encrypted value untouched.
              this.scope = null
              return
            }
          }
          for (const value of data.entries) {
            const draft = decode(value)
            if (!draft) continue
            if (expired.has(draft.localId)) {
              draft.expired = true
              prune = true
            }
            this.stored.add(draft.localId)
            if (!removed.has(draft.localId)) this.entries.set(key(draft.sent.kind, draft.target), draft)
          }
          for (const value of data.references) {
            if (!record(value)) continue
            const { localId, kind, clientId, since } = value
            if (typeof localId !== 'string' || !uuid.test(localId)) continue
            this.stored.add(localId)
            if (!removed.has(localId) && (kind === 'skill' || kind === 'routine') && validId(clientId) && integer(since) && keepReference(since))
              this.detached.set(clientId, { localId, kind, clientId, since })
          }
          prune ||= data.entries.length !== this.entries.size || data.references.length !== this.detached.size
        } else prune = !!text
      } catch { prune = true }
    }
    this.review(prune)
  }

  clear(): void {
    this.suspend()
    this.persist()
  }

  // Closing the editor tree also happens when opening the server picker.
  // Revoke its leases without erasing a draft belonging to the same account.
  suspend(): void {
    this.epoch++
    this.scope = null
    this.entries.clear()
    this.detached.clear()
    this.checking.clear()
    this.notices.length = 0
    this.versions.clear()
    this.stored.clear()
  }

  review(prune = false): void {
    if (!this.allows('skill', null)) this.permissions.skill++
    if (!this.allows('routine', null)) this.permissions.routine++
    for (const [k, d] of this.entries) {
      const access = this.allows(d.sent.kind, d.target, d)
      if (access !== true) {
        this.advance(k)
        if (access === 'checking') continue
        this.entries.delete(k)
        prune = true
      }
    }
    for (const [id, ref] of this.detached) {
      if (!this.allows(ref.kind, null) || !keepReference(ref.since)) {
        this.detached.delete(id)
        prune = true
      }
    }
    if (prune) this.persist()
    for (const notice of [...this.notices]) if (!this.allows(notice.kind, notice.id)) this.dismiss(notice)
  }

  dismiss(notice: { kind: Kind; id: string }): void {
    const index = this.notices.indexOf(notice)
    if (index !== -1) this.notices.splice(index, 1)
    this.changed()
  }

  private write(forms = this.entries, receipts = this.detached): boolean {
    if (!this.storage) return true
    try {
      const entries = [...forms.values()].map(decode)
      if (entries.includes(null)) return false
      const references = [...receipts.values()]
      this.storage.write(entries.length || references.length ? JSON.stringify({ scope: this.scope, entries, references }) : '')
      this.stored = new Set([...forms.values(), ...references].map(d => d.localId))
      return true
    } catch { return false }
  }

  private persist(stillHere?: () => boolean): void {
    if (!this.write()) {
      if (!stillHere) {
        // A locked vault may contain both revoked and still-authorized drafts.
        // Retire only the opaque ids missing from the remaining in-memory set.
        const kept = new Set([...this.entries.values(), ...this.detached.values()].map(d => d.localId))
        const removed = [...this.stored].filter(id => !kept.has(id))
        if (!kept.size) this.storage?.invalidate()
        else if (removed.length) this.storage?.invalidate(removed)
      } else if (stillHere()) {
        for (const entry of this.entries.values()) {
          if (entry.expired) this.storage?.expire?.(entry.localId)
        }
        this.problem()
      }
    }
    this.changed()
  }

  private supports(kind: Kind): boolean {
    return kind === 'routine' ? this.server.serves('routineMade') : this.server.serves('skillMade')
  }

  async receipt(kind: Kind, clientId: string): Promise<string | null | undefined> {
    if (!this.supports(kind)) return undefined
    try {
      const id = kind === 'routine' ? await this.server.request('routineMade', { clientId }) : await this.server.request('skillMade', { clientId })
      return id === null || identifier(id) ? id : undefined
    } catch { return undefined }
  }

  /** A detached receipt can only produce a notice. It never selects or updates a draft. */
  async updated(kind: Kind, visible: (id: string) => boolean): Promise<void> {
    this.review()
    for (const ref of this.detached.values()) {
      if (ref.kind !== kind || this.checking.has(ref)) continue
      this.checking.add(ref)
      const id = await this.receipt(kind, ref.clientId)
      this.checking.delete(ref)
      if (this.detached.get(ref.clientId) !== ref || !id || !visible(id) || !this.allows(kind, id) || !keepReference(ref.since)) continue
      if (decision('detached', false, true) === 'notify') this.notices.push({ kind, id })
      this.detached.delete(ref.clientId)
      this.persist()
    }
  }

  has(kind: Kind, target: string | null): boolean {
    const d = this.entries.get(key(kind, target))
    return !!d && this.allows(kind, target, d) === true
  }

  private advance(k: string): number {
    const next = (this.versions.get(k) ?? 0) + 1
    this.versions.set(k, next)
    return next
  }

  form(kind: Kind, target: string | null) {
    let k = key(kind, target)
    const epoch = this.epoch
    const permission = this.permissions[kind]
    let uncertain = false
    let version = this.versions.get(k)
    const valid = () => (!this.storage || this.scope !== null) && this.epoch === epoch && permission === this.permissions[kind] && this.versions.get(k) === version && this.allows(kind, target, this.entries.get(k)) === true
    const get = () => valid() ? this.entries.get(k) : undefined
    const occupied = (id: string) => id !== target && this.entries.has(key(kind, id))
    const put = (draft?: Attempt) => {
      if (!valid() || (draft?.target && occupied(draft.target))) return
      // Other editors may still be awaiting an answer for an older version of this slot.
      version = this.advance(k)
      this.entries.delete(k)
      if (draft) {
        if (target !== draft.target) {
          target = draft.target
          k = key(kind, target)
          version = this.advance(k)
        }
        this.entries.set(k, draft)
      }
      this.persist(draft ? valid : undefined)
    }
    const retry = (d: Attempt) => !d.expired && d.clientId !== null && dated.test(d.clientId) && protectedWindow(d.clientId, d.since)
      && this.server.serves('beginFormSave') && this.supports(kind)

    return {
      get, valid, occupied, discard: () => put(),
      identify: (id: string) => {
        const d = get()
        if (d?.clientId) put({ ...d, identified: id })
      },
      edit: (current: Words) => {
        const d = get()
        if (d && !deepEqual(d.current, current)) put({ ...d, current })
      },
      bind: (id: string, current: Words, revision: number, conflict: boolean, base: RoutineWords | null = null) => {
        const d = get()
        if (d) put({ ...d, target: id, clientId: null, pending: false, identified: null, current, revision, conflict, base })
      },
      begin: async () => {
        if (!this.server.serves('beginFormSave')) return randomUUID()
        const id = await this.server.request('beginFormSave', {})
        if (typeof id !== 'string' || !dated.test(id)) throw new Error('Invalid form identifier')
        return id
      },
      retain: () => valid() && !!get() && this.write() && valid(),
      send: (sent: Words, clientId: string | null, details: Partial<Pick<Attempt, 'revision' | 'conversation' | 'offset' | 'phone' | 'base'>> = {}): boolean => {
        if (!valid()) return false
        const next: Attempt = { localId: randomUUID(), target, sent, current: sent, clientId, pending: true, identified: null,
          since: Date.now(), revision: 0, conversation: '', offset: 0, phone: 0, base: null, conflict: false, ...details }
        // The destination could disappear while beginFormSave was in flight, before a draft existed.
        if (this.allows(kind, target, next) !== true) {
          this.advance(k)
          this.entries.delete(k)
          this.persist()
          return false
        }
        // Replace the attempt and detach the previous receipt in one protected write.
        // A rejected write must leave both the old attempt and the editor's lease intact.
        const before = get()
        const receipts = new Map(this.detached)
        if (before?.clientId && clientId !== before.clientId && keepReference(before.since)) {
          receipts.set(before.clientId, { localId: before.localId, kind, clientId: before.clientId, since: before.since })
        }
        if (!this.write(new Map(this.entries).set(k, next), receipts) || !valid()) return false
        this.detached = receipts
        this.entries.set(k, next)
        version = this.advance(k)
        uncertain = false
        this.changed()
        return valid()
      },
      refused: (error: unknown) => {
        if (!refused(error)) return false
        const d = get()
        if (d?.clientId && refusedAs(error, 'form-expired')) put({ ...d, expired: true })
        else if (decision('refused', false, false) === 'fresh') put()
        return true
      },
      choice: (current: Words) => {
        const d = get()
        if (!d?.clientId) return null
        if (d.identified) return 'check'
        return decision('unknown', !deepEqual(d.sent, current), !uncertain && retry(d))
      },
      check: async <T extends { id: string }>(intent: Intent, read: () => Promise<readonly T[] | null>, matches: (item: T) => boolean) => {
        const d = get()
        if (!d?.pending) return { action: 'save' } as const
        const id = d.identified ?? (d.clientId ? await this.receipt(kind, d.clientId) : d.target)
        const latest = get()
        if (!latest || latest.clientId !== d.clientId) return { action: 'clear' } as const
        if (id && d.clientId && !d.identified) put({ ...latest, identified: id })
        const list = await read().catch(() => null)
        const current = get()
        if (!current || current.clientId !== d.clientId) return { action: decision('denied', false, false) } as const
        const item = list?.find(x => x.id === id)
        const changed = !deepEqual(d.sent, current.current)
        if (kind === 'routine' && d.target) {
          if (!item) return { action: 'unknown', read: !!list } as const
          if (!matches(item)) return { action: 'edit', item, conflict: true } as const
        }
        if (item && (d.clientId || matches(item))) {
          if (occupied(item.id)) return { action: 'occupied' } as const
          return { action: decision('found', changed, false), item, conflict: !matches(item) } as const
        }
        if (!d.clientId) return { action: list && intent === 'save' ? 'save' : 'unknown', item, read: !!list } as const
        uncertain = id === undefined || list === null
        const action = decision('unknown', changed, retry(d) && id === null && list !== null)
        if (intent === 'retry' && action === 'retry') return { action: 'resend' } as const
        if (intent === 'another' && action === 'confirm' && !id) return { action: 'save' } as const
        return { action: 'unknown', read: !!list } as const
      },
    }
  }
}
export type DraftForm = ReturnType<FormDrafts['form']>
