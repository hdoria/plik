import { AiHere, type PlanProvider, SIGN_IN_CODE, automaticNames } from './AiAccounts'
import { type InviteLine, refused } from './InviteDesk'
import { L } from './L'
import { type JSON, DecodingError, at, obj, str } from './Models'
import { asServerKeeps } from './Names'

const REASONS = ['missing', 'refused', 'expired', 'managed', 'declined', 'unsure'] as const
export type SignInFailure = (typeof REASONS)[number]

/** Where a sign-in stands on the server, by its attempt. */
type SignIn = { readonly attempt: string } & (
  | { readonly state: 'preparing' | 'done' }
  // checking: whether the page's code got there. Null: this server doesn't say.
  | { readonly state: 'waiting'; readonly url: string; readonly userCode: string | null; readonly checking: boolean | null }
  | { readonly state: 'failed'; readonly reason: SignInFailure }
)

function decodeSignIn(json: JSON | undefined): SignIn {
  const o = obj(json)
  const [attempt, state, url] = [str(at(o, 'attempt')), str(at(o, 'state')), str(at(o, 'url'))]
  if (attempt !== undefined && attempt !== '') {
    if (state === 'preparing' || state === 'done') return { attempt, state }
    if (state === 'waiting' && url !== undefined) {
      const checking = at(o, 'checking')
      return { attempt, state, url, userCode: str(at(o, 'userCode')) ?? null, checking: typeof checking === 'boolean' ? checking : null }
    }
    // A reason newer than this app still ended it.
    if (state === 'failed') return { attempt, state, reason: REASONS.find((r) => r === str(at(o, 'reason'))) ?? 'unsure' }
  }
  throw new DecodingError('not a sign-in')
}

/**
 * What the sheet shows. waiting: for the code the page gives or, with a `userCode`, for the person to
 * type that one there. refused: it didn't start. maybeStarted: nothing says whether it did. failed: it
 * started and ended, `said` in the server's words. inDoubt: nothing says how it ended, and the list is
 * who knows.
 */
export type SignInStep =
  | { readonly kind: 'idle' | 'preparing' | 'maybeStarted' | 'inDoubt' }
  | { readonly kind: 'waiting'; readonly url: string; readonly userCode: string | null }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'failed'; readonly reason: SignInFailure; readonly said: string | null }
  | { readonly kind: 'connected'; readonly plan: string | null }

/** The refusal of a name in use, by the server's code: its words change with the language. */
export const nameTaken = (e: unknown): boolean => refused(e) && e instanceof Error && 'code' in e && e.code === 'name-taken'
/** Only what the Store throws has words for the person. */
const wordsOf = (e: unknown): string => (e instanceof Error && 'offline' in e ? e.message : L.t('Resposta inesperada do servidor.'))

/**
 * Signing in to a subscription (docs/adr/0012), new or again: what goes to the server, and when. The
 * sheet draws what it says; `changed` tells it to. The code the person brings from the page goes by
 * and is kept nowhere. Leaving cancels it: one sign-in at a time is what the server takes.
 */
export class SignInDesk {
  /** How long between two readings of where it stands, in milliseconds. */
  static readonly EVERY = 1500

  step: SignInStep = { kind: 'idle' }
  provider: PlanProvider = 'anthropic'
  /** What the account is called, or will be. */
  name = ''
  /** The server is checking the code. */
  finishing = false
  /** And its answer never came: the readings go on until they say. */
  unanswered = false
  /** The last code never got to the server: it is asked for again. */
  notArrived = false

  /** Goes up with each sign-in and each leaving: what an older one still hears is let go. */
  private run = 0
  private busy = false
  /** The account being signed in to, once there is one, and the last attempt at it. */
  private id: string | null = null
  private attempt: string | null = null
  /** The name of a new account whose answer never came: it may be there, until there is one to sign in to. */
  private doubted: string | null = null
  /** How many codes went up in this attempt, and whether one of them had no answer: it may still be the one being checked. */
  private codes = 0
  private codeInDoubt = false
  /** Why the server refused the last one, when the one before was in doubt. */
  private no: string | null = null
  /** The start on its way, and the leaving. */
  private starting: Promise<void> = Promise.resolve()
  private leaving: Promise<void> = Promise.resolve()

  constructor(private readonly line: InviteLine, private readonly changed: () => void = () => {}) {}

  /** A new account, called `base` or the first of its names that no one has. */
  connect(provider: PlanProvider, base: string): Promise<void> {
    if (this.busy) return this.starting
    this.provider = provider
    const { doubted } = this
    return this.start(null, async (current) => {
      // One that may be there is looked for before another is asked for, and gone on with.
      let made = doubted === null ? null : await this.madeBefore(provider, doubted)
      const names = automaticNames(base)
      for (const [i, name] of names.entries()) {
        if (made !== null || !current()) break
        this.name = name
        this.changed()
        try {
          const answer = obj((await this.line.request('connectAiAccount', { provider, name })) ?? undefined)
          const id = str(at(answer, 'id'))
          if (id === undefined) throw new DecodingError('no id')
          this.id = id
          this.doubted = null
          return this.opened(at(answer, 'signIn'))
        } catch (e) {
          if (current() && this.maybe(e)) this.doubted = name
          // It got there after it was looked for.
          if (nameTaken(e) && name === doubted) made = await this.madeBefore(provider, name)
          if (made === null && (!nameTaken(e) || i === names.length - 1 || !current())) throw e
        }
      }
      if (made === null || doubted === null || !current()) throw new Error('no name')
      this.name = doubted
      this.doubted = null
      this.id = made
      this.changed()
      return this.opened((await this.line.request('signInAiAccount', { id: made })) ?? undefined)
    })
  }

  /** The account of that name this person made and never signed in to, if it is there. Throws when nobody can tell. */
  private async madeBefore(provider: PlanProvider, name: string): Promise<string | null> {
    const here = AiHere.installation((await this.line.request('aiSettings', {})) ?? null)
    return here.accounts.find((a) => a.mine && a.provider === provider && a.name === asServerKeeps(name) && a.signedInAt === null)?.id ?? null
  }

  /** Whether the start may have happened all the same: no answer came, or none that says which account it made. */
  private maybe(e: unknown): boolean {
    return !refused(e) && (this.id === null || (e instanceof Error && 'offline' in e))
  }

  /** An account there is, signed out. */
  again(a: { readonly id: string; readonly provider: PlanProvider; readonly name: string }): Promise<void> {
    if (this.busy) return this.starting
    this.provider = a.provider
    this.name = a.name
    return this.startAgain(a.id)
  }

  /** From the beginning, after one that didn't start, ended, or can't tell how it ended. */
  retry(): Promise<void> {
    if (this.busy) return this.starting
    return this.id === null ? this.connect(this.provider, automaticNames(this.name.replace(/ [2-9]$/, ''))[0]!) : this.startAgain(this.id)
  }

  private startAgain(id: string): Promise<void> {
    return this.start(id, async () => this.opened((await this.line.request('signInAiAccount', { id })) ?? undefined))
  }

  /** The attempt is kept before the rest is read: one this app can't follow is still there to cancel. */
  private opened(json: JSON | undefined): SignIn {
    this.attempt = str(at(obj(json), 'attempt')) ?? this.attempt
    return decodeSignIn(json)
  }

  private start(id: string | null, ask: (current: () => boolean) => Promise<SignIn>): Promise<void> {
    const run = ++this.run
    const current = () => this.run === run
    this.busy = true
    this.show({ kind: 'preparing' })
    const left = this.leaving
    this.starting = (async () => {
      // One left behind is cancelled first: the server would refuse this one, or end it with the other.
      await left
      if (!current()) return
      // The attempt before this one stays until there is another: leaving still has it to cancel.
      if (id !== this.id) this.attempt = null
      this.id = id
      this.codeInDoubt = false
      this.no = null
      try {
        const signIn = await ask(current)
        if (!current()) return
        this.take(signIn)
        void this.follow(run, signIn.attempt)
      } catch (e) {
        if (current()) this.show(this.maybe(e) ? { kind: 'maybeStarted' } : { kind: 'refused', why: wordsOf(e) })
      } finally {
        if (current()) this.busy = false
      }
    })()
    return this.starting
  }

  /** The code the page gave. Once, unless it never got there: the attempt ends with it. */
  async finish(typed: string): Promise<void> {
    const code = typed.trim()
    const { id, attempt, run, step } = this
    if (this.finishing || id === null || attempt === null || step.kind !== 'waiting' || step.userCode !== null || code === '' || code.length > SIGN_IN_CODE) return
    this.finishing = true
    this.notArrived = false
    this.codes++
    this.no = null
    this.changed()
    try {
      const signed = await this.line.request('finishAiAccount', { id, attempt, code })
      if (this.run === run) this.show({ kind: 'connected', plan: str(at(obj(signed ?? undefined), 'plan')) ?? null })
    } catch (e) {
      if (this.run !== run) return
      // A second one is refused while the first is being checked: the readings say which it was.
      if (refused(e)) this.no = wordsOf(e)
      if (refused(e) && !this.codeInDoubt) return this.show({ kind: 'failed', reason: 'refused', said: this.no })
      this.unanswered = this.codeInDoubt = true
      this.changed()
    }
  }

  /** The person closed it, or went back. Ends when the server has let it go. */
  leave(): Promise<void> {
    const over = this.step.kind === 'connected' || this.step.kind === 'idle'
    const starting = this.starting
    this.run++
    this.busy = false
    this.doubted = null
    this.finishing = this.unanswered = this.notArrived = false
    this.step = { kind: 'idle' }
    this.changed()
    if (over) return this.leaving
    this.leaving = (async () => {
      await starting
      const { id, attempt } = this
      this.id = this.attempt = null
      if (id === null || attempt === null) return
      // Without an answer, the server ends it by itself after ten minutes.
      await this.line.request('cancelAiAccount', { id, attempt }).catch(() => null)
    })()
    return this.leaving
  }

  private show(step: SignInStep): void {
    this.step = step
    this.finishing = this.unanswered = this.notArrived = false
    this.changed()
  }

  private take(s: SignIn): void {
    switch (s.state) {
      case 'preparing': return this.show({ kind: 'preparing' })
      case 'done': return this.show({ kind: 'connected', plan: null })
      case 'failed': return this.show({ kind: 'failed', reason: s.reason, said: s.reason === 'refused' ? this.no : null })
      case 'waiting': {
        // With no word of it, still being checked and never got there read the same.
        if (this.unanswered && s.checking !== false) return
        if (this.unanswered && this.no !== null) return this.show({ kind: 'failed', reason: 'refused', said: this.no })
        const notArrived = this.unanswered || this.notArrived
        this.show({ kind: 'waiting', url: s.url, userCode: s.userCode })
        // One that got there after all is waited for, as if it had never been asked for again.
        if (s.checking === true) this.finishing = this.unanswered = this.codeInDoubt = true
        else this.notArrived = notArrived
        this.changed()
      }
    }
  }

  /** Where it stands, read again while it can change on its own. */
  private async follow(run: number, attempt: string): Promise<void> {
    const open = () => this.run === run && (this.step.kind === 'preparing' || this.step.kind === 'waiting')
    while (open()) {
      await new Promise((next) => setTimeout(next, SignInDesk.EVERY))
      // While a code is being checked, its own answer says how it ended.
      if (!open() || this.id === null || (this.finishing && !this.unanswered)) continue
      const { codes } = this
      let now: SignIn | null
      try {
        const said = await this.line.request('aiAccountSignIn', { id: this.id, attempt })
        now = said === null ? null : decodeSignIn(said)
      } catch {
        continue // The next reading may get there: the page is open in the browser, and the app was asleep.
      }
      // One asked for before the last code went up says nothing of it.
      if (!open() || codes !== this.codes || (this.finishing && !this.unanswered)) continue
      if (now !== null) this.take(now)
      else if (this.codeInDoubt) this.show({ kind: 'inDoubt' })
      else this.show({ kind: 'failed', reason: 'expired', said: null })
    }
  }
}
