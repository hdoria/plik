import { type InviteChoices, type InviteDraft, type InviteMail, type InviteRights, type InviteSummary, NewInvite, OpenInvite, inviteLink } from './Invites'
import { Decodable, type JSON, keyed, listOf } from './Models'
import { asServerKeeps } from './Names'
import { Reread } from './Reread'

/** Who asks the server (the Store). What it throws says in `offline` whether the answer never came, and in `code` which one came (`refused`). */
export interface InviteLine {
  request(method: string, params: Record<string, JSON>): Promise<JSON | null>
}

/**
 * The server's no: what was asked wasn't done, or isn't this person's to see. Anything else leaves it in doubt: no answer,
 * one that can't be read, or a server that failed (FAILED in src/shared/rpc.ts), which doesn't know how far it went.
 * An older server doesn't say that it failed, and its failure still reads as a no.
 */
export const refused = (e: unknown): boolean => e instanceof Error && 'offline' in e && e.offline === false && !('code' in e && e.code === 'failed')

/** No answer came, so a read can go again by itself, as on the page (read-again.ts). Not after a server that failed: it did answer. */
export const unanswered = (e: unknown): boolean => e instanceof Error && 'offline' in e && e.offline === true

/** Which refusal of the server's it is, by its code: its words change with the language. */
export const refusedAs = (e: unknown, code: string): boolean => refused(e) && e instanceof Error && 'code' in e && e.code === code

/** The server's no because the invite isn't open: used, cancelled, or with another link by now. */
const notOpen = (e: unknown): boolean => refused(e) && e instanceof Error && 'code' in e && e.code === 'not-found'

/** The server's no because of the address said, which goes beside it. */
export const aboutEmail = (e: unknown): boolean => refused(e) && e instanceof Error && 'code' in e && (e.code === 'email-required' || e.code === 'email-invalid' || e.code === 'email-taken')

/** An invite just made or renewed, for the sheet that sends it. Its link lives only there. */
export class MadeInvite {
  readonly link!: string

  constructor(
    /** Its own on this desk: two may wait to be sent. */
    readonly id: number,
    /** What the list of open invites calls it. */
    readonly invite: string | null,
    link: string,
    readonly name: string,
    readonly email: string,
    readonly mail: InviteMail | null,
    readonly summary: InviteSummary,
  ) {
    // The code is in it: out of what a log or JSON.stringify writes.
    Object.defineProperty(this, 'link', { value: link, enumerable: false })
  }

  /** The same link, saying what the server kept of it. What was chosen for them to see is not in the list. */
  as(i: OpenInvite): MadeInvite {
    return new MadeInvite(this.id, this.invite, this.link, i.name?.trim() ?? '', i.email ?? this.email, this.mail, { ...i.summary, sees: this.summary.sees })
  }
}

/**
 * How taking an invite back ended. 'gone': it was no longer open (used, cancelled, or with another link by now), and
 * nothing was cancelled. 'closed': no longer open either, and it may have been this person who did it: they had asked
 * before, and the answer never came. 'unsure': the answer never came, and the list doesn't show it cancelled, or didn't come.
 * `joined`: the answer never came, it is no longer open, and these came into the team since the asking. The server doesn't
 * say by which invite: it is for the person to see that the cancelling may have come late.
 */
export type Revoked = 'done' | 'gone' | 'closed' | 'unsure' | { readonly joined: readonly string[] }

/** Who is on the team (`peopleAndRoles`): the name of each, by their id. */
const teamOf = (json: JSON): ReadonlyMap<string, string> =>
  new Map(keyed(json).need('people', listOf((one: JSON): [string, string] => [keyed(one).need('id', Decodable.string), keyed(one).need('name', Decodable.string)])))

/**
 * What the sheet of a new invite shows: the form, the link made, or why there is neither. 'waiting': what the person may
 * do is being asked again. 'taken': they may no longer make that invite, and the server took it back.
 */
export type InviteFace = 'form' | 'waiting' | 'taken' | MadeInvite

/**
 * Making, renewing and taking back invites, and the list of the ones open: what goes to the server,
 * and when. The screens draw what it says; `changed` tells them to.
 */
export class InviteDesk {
  /** The open invites as last read; null until they come, or when the server says no. */
  list: readonly OpenInvite[] | null = null
  /** The invites whose link is still to be sent, the oldest first: the screen shows one at a time, and `sent` brings the next. */
  ready: readonly MadeInvite[] = []
  /** One is on its way, or made: this desk makes one. */
  sending = false
  /** The answer to the last one never came: it may have been made. Nothing goes until the person says they looked (`checked`). */
  unsure = false

  /** The invites with something asked, and whether the answer (or the failure) came. */
  private readonly held = new Map<string, boolean>()
  /** The invites this person cancelled here, and whether the server said so. */
  private readonly cancelled = new Map<string, boolean>()
  /** Who was on the team before each was asked to be cancelled, while it was still open. */
  private readonly teams = new Map<string, ReadonlyMap<string, string>>()
  /** What the person may do, as the screen last told; null while no one knows, and undefined before it tells. */
  private rights: InviteRights | null | undefined
  /** A link went with the right to make it. */
  private taken = false
  private reads = new Reread()
  private reading: Promise<void> = Promise.resolve()
  /** What the last reading failed with. */
  private failure: { readonly error: unknown } | null = null
  private count = 0
  /** Goes up when the person signs out: an answer asked before is no one's. */
  private session = 0

  constructor(private readonly line: InviteLine, private readonly origin: string, private readonly changed: () => void = () => {}) {}

  /** The last reading failed. */
  get lost(): boolean {
    return this.failure !== null
  }

  /** The link to show now: none while no one knows what the person may do. */
  get link(): MadeInvite | null {
    return this.rights === null ? null : (this.ready[0] ?? null)
  }

  get face(): InviteFace {
    if (this.taken) return 'taken'
    return this.ready.length === 0 ? 'form' : (this.link ?? 'waiting')
  }

  /** What the person may do now. A link they could no longer make goes, and doesn't come back with the right. */
  follow(rights: InviteRights | null): void {
    const before = this.face
    this.rights = rights
    const kept = this.ready.filter((m) => this.keeps(m.summary))
    if (kept.length < this.ready.length) {
      this.ready = kept
      this.taken = true
    }
    if (this.face !== before) this.changed()
  }

  private keeps(s: InviteSummary): boolean {
    return !this.rights || this.rights.keeps(s)
  }

  /** Why this draft can't go: what was picked is gone, the rights aren't the ones the form opened with, or it doesn't say whom it is for. */
  blocked(draft: InviteDraft, opened: InviteRights, now: InviteRights | null, here: InviteChoices): 'choices' | 'email' | 'rights' | null {
    if (now === null || now.role !== opened.role || !now.issues) return 'rights'
    if (draft.asksAccess(opened) && draft.stale(here)) return 'choices'
    return here.asksEmail === true && draft.email.trim() === '' ? 'email' : null
  }

  /** The invite, now in `ready`, or null when nothing was sent or no one knows if it was made (`unsure`). Throws the server's no. */
  async make(draft: InviteDraft, opened: InviteRights, now: InviteRights | null, here: InviteChoices): Promise<MadeInvite | null> {
    if (this.sending || this.unsure || this.blocked(draft, opened, now, here) !== null) return null
    const { session } = this
    this.sending = true
    this.changed()
    try {
      const answer = await this.line.request('invitePerson', draft.params(opened))
      const made = this.made(session, answer, asServerKeeps(draft.name), draft.email.trim(), draft.summary(opened, here.teams))
      if (made !== null) void this.read() // it says what the server kept
      return made
    } catch (e) {
      if (session !== this.session) return null
      if (!refused(e)) {
        this.unsure = true
        await this.read()
        if (session !== this.session) return null
      }
      this.sending = false
      this.changed()
      if (refused(e)) throw e
      return null
    }
  }

  /** This one was sent, or closed: a second tap takes no other. */
  sent(id: number): void {
    this.ready = this.ready.filter((m) => m.id !== id)
    this.changed()
  }

  /** Signed out: nothing of the invites stays, and what is on its way comes to nothing. */
  close(): void {
    this.session += 1
    this.list = null
    this.ready = []
    this.failure = null
    this.sending = this.unsure = this.taken = false
    this.held.clear()
    this.cancelled.clear()
    this.teams.clear()
    this.reads = new Reread()
    this.changed()
  }

  /** The person looked at the list, and the invite isn't there. */
  checked(): void {
    if (this.sending || this.list === null || this.lost) return
    this.unsure = false
    this.changed()
  }

  /** Something was asked of it, and the list doesn't say yet what became of it. */
  holds(id: string): boolean {
    return this.held.has(id)
  }

  /** Another link for it, now in `ready`. null when it is held. */
  async renew(i: OpenInvite): Promise<MadeInvite | null> {
    if (!this.take(i)) return null
    const { session } = this
    try {
      return this.made(session, await this.line.request('renewInvite', { id: i.id }), i.name?.trim() ?? '', i.email ?? '', i.summary)
    } catch (e) {
      if (session !== this.session) return null
      throw e
    } finally {
      this.answered(i, session)
    }
  }

  /**
   * Takes it back, and the list is read again. It looks at the list first: an older server takes an id that
   * isn't open in silence. When the answer never comes, the list and who is on the team say how it ended. null when it
   * is held. Throws when it can't look, or the server says another no.
   */
  async revoke(i: OpenInvite): Promise<Revoked | null> {
    if (this.cancelled.get(i.id) === true) return 'done'
    if (!this.take(i)) return null
    const { session } = this
    const team = await this.team() // before the list that still has it: whoever is new after that came in later
    if (session !== this.session) return null
    await this.read()
    if (session !== this.session) return null
    if (this.failure !== null || !this.list?.some((x) => x.id === i.id)) {
      this.held.delete(i.id)
      this.changed()
      if (this.failure !== null) throw this.failure.error
      return this.closed(i)
    }
    if (team !== null) this.teams.set(i.id, team)
    const before = this.list.map((x) => x.id)
    try {
      await this.line.request('revokeInvite', { id: i.id })
    } catch (e) {
      if (session !== this.session) return null
      if (refused(e) && !notOpen(e)) {
        this.answered(i, session)
        throw e
      }
      if (!refused(e)) this.cancelled.set(i.id, false)
      this.held.set(i.id, true)
      await this.read()
      if (session !== this.session) return null
      return notOpen(e) ? this.closed(i) : this.listed(i, before)
    }
    if (session !== this.session) return null
    this.cancelled.set(i.id, true)
    this.answered(i, session)
    return 'done'
  }

  /** How cancelling it ended, by the list read after the answer was lost. One that wasn't there `before` may be its other link. */
  private listed(i: OpenInvite, before: readonly string[]): Promise<Revoked | null> | Revoked {
    if (this.list === null || this.list.some((x) => x.id === i.id)) return 'unsure'
    return this.ended(i, this.list.some((x) => !before.includes(x.id)) ? 'closed' : 'done')
  }

  /** It isn't open, and not by this asking. */
  private closed(i: OpenInvite): Promise<Revoked | null> | Revoked {
    return this.cancelled.has(i.id) ? this.ended(i, 'closed') : 'gone'
  }

  /** It is off the list, and an answer about it was lost: `how` it ended if no one came in since. It may have been used. */
  private async ended(i: OpenInvite, how: 'closed' | 'done'): Promise<Revoked | null> {
    const { session } = this
    const now = await this.team()
    if (session !== this.session) return null
    const before = this.teams.get(i.id)
    if (before === undefined || now === null) return 'closed'
    const joined = [...now].filter(([id]) => !before.has(id)).map(([, name]) => name)
    if (joined.length > 0) return { joined }
    if (how === 'done') this.cancelled.set(i.id, true)
    return how
  }

  /** Who is on the team now, or null when no one knows: it stops nothing. */
  private async team(): Promise<ReadonlyMap<string, string> | null> {
    try {
      return teamOf(await this.line.request('peopleAndRoles', {}))
    } catch {
      return null
    }
  }

  /** The list again, one reading at a time. Ends with one asked after this. */
  read(): Promise<void> {
    if (this.reads.ask()) this.reading = this.readOnce()
    return this.reading
  }

  private async readOnce(): Promise<void> {
    const { session } = this
    // Another link gives an invite another id, and taking back the old one does nothing.
    // So a row waits for a list asked after its answer, or after its failure, which may be only the answer's.
    const answered = [...this.held].filter(([, done]) => done).map(([id]) => id)
    try {
      const list = OpenInvite.list(await this.line.request('openInvites', {}))
      if (session !== this.session) return
      this.list = list
      this.failure = null
      for (const id of answered) this.held.delete(id)
      this.ready = this.ready.map((m) => {
        const kept = list.find((i) => i.id === m.invite)
        return kept === undefined ? m : m.as(kept)
      })
    } catch (error) {
      if (session !== this.session) return
      if (refused(error)) this.list = null
      this.failure = { error }
    }
    const { again } = this.reads.ended()
    this.changed()
    if (again && this.reads.ask()) await this.readOnce()
  }

  private take(i: OpenInvite): boolean {
    if (this.held.has(i.id)) return false
    this.held.set(i.id, false)
    this.changed()
    return true
  }

  private answered(i: OpenInvite, session: number): void {
    if (session !== this.session) return
    this.held.set(i.id, true)
    void this.read()
  }

  private made(session: number, answer: JSON | null, name: string, email: string, summary: InviteSummary): MadeInvite | null {
    if (session !== this.session) return null
    const invite = NewInvite.decode(answer)
    const link = inviteLink(this.origin, invite.code)
    if (link === null) throw new Error('no link')
    const made = new MadeInvite((this.count += 1), invite.id, link, name, email, invite.mail, summary)
    if (!this.keeps(summary)) {
      this.taken = true
      this.changed()
      return null
    }
    this.ready = [...this.ready, made]
    this.changed()
    return made
  }
}
