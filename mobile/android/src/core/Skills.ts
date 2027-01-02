import { FormDrafts, type DraftForm, type Intent, type SkillWords } from './FormDrafts'
import { refused } from './InviteDesk'
import { type Agent, type JSON, Skill, SkillVersion } from './Models'
import { Reread } from './Reread'
import type { Event } from './Wire'

// The same rules as the web page's (src/renderer/src/components/skills): what a change to a skill
// sends, and who may follow one.

/** A skill's name, when to use it and recipe in one text: what a version keeps, to compare. */
export const skillText = (s: Pick<Skill, 'name' | 'description' | 'body'>): string => `${s.name}\n${s.description}\n\n${s.body}`

/** The server takes a change only over the revision it was made from (`expectedAt`), and refuses it over a newer one. */
export const skillParams = {
  archive: (s: Skill, archived: boolean): Record<string, JSON> => ({
    archived,
    expectedAt: s.updatedAt,
    id: s.id,
  }),
  remove: (s: Skill): Record<string, JSON> => ({ expectedAt: s.updatedAt, id: s.id }),
  restore: (s: Skill, v: SkillVersion): Record<string, JSON> => ({
    expectedAt: s.updatedAt,
    skillId: s.id,
    versionId: v.id,
  }),
}

/** A name as the server keeps it (skillName in src/core/postgres/skills.ts). */
const keptName = (name: string): string =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)

interface Written {
  readonly name: string
  readonly description: string
  readonly body: string
  /** The agents that follow it; none: every agent. */
  readonly agents: readonly string[]
}

/** A skill being written. It holds the skill as it was opened: what arrives meanwhile doesn't move its revision. */
export class SkillForm implements Written {
  /** Past this many characters the page notes that a recipe is long (RECOMMENDED_SKILL_BODY_LENGTH in src/shared/skills.ts). */
  static readonly RECOMMENDED = 10_000

  readonly name: string
  readonly description: string
  readonly body: string
  readonly agents: readonly string[]

  private constructor(
    readonly opened: Skill | null,
    w: Written
  ) {
    this.name = w.name
    this.description = w.description
    this.body = w.body
    this.agents = w.agents
  }

  static of(skill: Skill | null): SkillForm {
    return new SkillForm(skill, skill ?? { agents: [], body: '', description: '', name: '' })
  }

  with(p: Partial<Written>): SkillForm {
    return new SkillForm(this.opened, { ...this, ...p })
  }

  /** The same text, over this version of the skill. */
  over(skill: Skill): SkillForm {
    return new SkillForm(skill, this)
  }

  /** What is written is the same in both. */
  same(as: SkillForm): boolean {
    return this.name === as.name && this.description === as.description && this.body === as.body
      && this.agents.length === as.agents.length && this.agents.every((id, i) => id === as.agents[i])
  }

  /** This skill, as the server has it, says what is written here. */
  isIn(s: Skill): boolean {
    const followers = new Set(this.agents)
    return s.state === 'active' && s.name === keptName(this.name)
      && s.description.trim() === this.description.trim() && s.body.trim() === this.body.trim()
      && new Set(s.agents).size === followers.size && s.agents.every((id) => followers.has(id))
  }

  /** How many characters the recipe has past what is recommended. */
  get excess(): number {
    return Math.max(0, this.body.length - SkillForm.RECOMMENDED)
  }

  get ready(): boolean {
    return [this.name, this.description, this.body].every((text) => text.trim().length > 0)
  }

  get dirty(): boolean {
    const was = SkillForm.of(this.opened)
    const before = new Set(was.agents)
    return skillText(this) !== skillText(was) || this.agents.length !== before.size || !this.agents.every((id) => before.has(id))
  }

  /** What `saveSkill` takes: only the fields a person writes. The server keeps the others as they are. */
  get params(): Record<string, JSON> {
    const written = {
      agents: [...this.agents],
      body: this.body,
      description: this.description,
      name: this.name.trim(),
    }
    return this.opened === null
      ? { skill: written }
      : { expectedAt: this.opened.updatedAt, skill: { ...written, id: this.opened.id } }
  }

  get everyone(): boolean {
    return this.agents.length === 0
  }

  /** Who can be picked: the team, and an archived agent only while it still follows the skill. */
  pickable(all: readonly Agent[]): Agent[] {
    return all.filter((a) => a.isTeam || (a.archived && this.agents.includes(a.id)))
  }

  /** For every agent, or for some: these start from who used it for being everyone's, which leaves out one in test. */
  forEveryone(on: boolean, all: readonly Agent[]): SkillForm {
    if (on || !this.everyone) return on ? this.with({ agents: [] }) : this
    const team = this.pickable(all)
    const released = team.filter((a) => a.raw.testing !== true)
    return this.with({ agents: (released.length > 0 ? released : team).map((a) => a.id) })
  }

  /** The only one left of those that can be picked. Without it the list would be empty, which means every agent. */
  isLast(id: string, all: readonly Agent[]): boolean {
    const here = this.pickable(all).filter((a) => this.agents.includes(a.id))
    return here.length === 1 && here[0]?.id === id
  }

  flip(id: string, all: readonly Agent[]): SkillForm {
    if (!this.agents.includes(id)) return this.with({ agents: [...this.agents, id] })
    return this.isLast(id, all) ? this : this.with({ agents: this.agents.filter((x) => x !== id) })
  }
}

/** Whether the list here is the server's: it is on its way, or it didn't come. Only one that is here may be called empty. */
export type SkillsStanding = 'here' | 'reading' | 'failed'

export type SkillAction = 'edit' | 'archive' | 'unarchive' | 'remove'

/** What a person sees of the skills and may do with them: everyone reads the ones in use; the rest is an admin's. */
export class SkillLibrary {
  readonly active: readonly Skill[]
  readonly archived: readonly Skill[]

  constructor(
    skills: readonly Skill[],
    /** Writes new ones, and reads the history. */
    readonly admin: boolean,
    readonly standing: SkillsStanding = 'here'
  ) {
    const named = [...skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    this.active = named.filter((s) => s.state === 'active')
    this.archived = admin ? named.filter((s) => s.state === 'archived') : []
  }

  find(id: string): Skill | null {
    return [...this.active, ...this.archived].find((s) => s.id === id) ?? null
  }

  /** Saving brings an archived one back into use: that is asked for by its own name. */
  actions(s: Skill): readonly SkillAction[] {
    if (!this.admin) return []
    return s.state === 'archived' ? ['unarchive', 'remove'] : ['edit', 'archive', 'remove']
  }
}

/** What came of a change. Busy: an earlier one to the same skill is still going, and this one wasn't sent. */
export type SkillChange = { readonly kind: 'done' } | { readonly kind: 'busy' } | { readonly kind: 'failed'; readonly error: unknown }

/** The skills this person sees, kept as the server has them, and the changes to them. (Skills.swift) */
export class SkillBook {
  /** Whether `skills` is the server's list. */
  standing: SkillsStanding = 'reading'
  private list: readonly Skill[] = []
  /** `skills` came from the server, though maybe before a read that failed: one saved has its place in it. */
  private known = false
  private open = true
  /** Goes up when what this person may see is another: what was asked before has no place here. */
  private view = 0
  private readonly reads = new Reread()
  private reading: Promise<boolean> = Promise.resolve(false)
  private readonly changing = new Set<string>()

  constructor(
    private readonly request: (method: string, params: Record<string, JSON>) => Promise<JSON | null>,
    private readonly changed: () => void
  ) {}

  get skills(): readonly Skill[] {
    return this.list
  }

  /** A snapshot came, with the skills in it. */
  opened(skills: readonly Skill[]): void {
    this.open = true
    this.anew(skills, 'here')
  }

  /** Signed out: nothing stays, nor what is still on its way. */
  left(): void {
    this.open = false
    this.anew([], 'reading')
  }

  private anew(skills: readonly Skill[], standing: SkillsStanding): void {
    this.view++
    this.reads.told()
    this.list = skills
    this.known = standing === 'here'
    this.standing = standing
  }

  /**
   * News from the server that may change what this person sees. `was`: the agent as it was here.
   * Whoever lost access may not keep a skill because the read failed: what is here goes at once.
   */
  heard(e: Event, was: Agent | null = null): void {
    if (e.kind === 'skillsChanged') void this.read()
    else if (e.kind === 'people') this.withdraw()
    else if (e.kind === 'agent') {
      // An agent archived, brought back or deleted comes with no word about the skills only it follows.
      if (was === null) void this.read()
      else if (was.archived !== e.agent.archived || was.deleted !== e.agent.deleted) this.withdraw()
    }
  }

  private withdraw(): void {
    this.anew([], 'reading')
    this.changed()
    void this.read()
  }

  /**
   * The list again. It ends when what is here is from after it was asked for: true. A read that fails leaves
   * what is here, and says so in `standing`: false.
   */
  read(): Promise<boolean> {
    if (!this.open) return Promise.resolve(false)
    if (this.reads.ask()) {
      if (this.standing === 'failed') {
        this.standing = 'reading'
        this.changed()
      }
      this.reading = this.take()
    }
    return this.reading
  }

  private async take(): Promise<boolean> {
    for (;;) {
      let list: Skill[] | null = null
      try {
        list = Skill.list((await this.request('listSkills', {})) ?? null)
      } catch {
        /* The next change, or the next opening, reads it again. */
      }
      const { keep, again } = this.reads.ended()
      if (!this.open) return false
      const came = keep && list !== null
      if (came && list !== null) this.list = list
      const more = again && this.reads.ask()
      if (came) {
        this.known = true
        this.standing = 'here'
      } else if (!more) this.standing = 'failed'
      if (came || !more) this.changed()
      if (!more) return came
    }
  }

  /**
   * Throws what the server refused, for the form. The skill comes back as it was kept, and is here at once:
   * the next change goes over its revision, and no one waits for the list. Null: the answer can't be read.
   * `clientId`: a new one's own. Asked again with it, the server answers with the skill it made then, as it is now;
   * one from before that takes the id and doesn't look at it.
   */
  async save(form: SkillForm, clientId: string | null = null): Promise<Skill | null> {
    const { view } = this
    const answer = await this.request('saveSkill', { ...form.params, ...(clientId !== null && { clientId }) })
    let saved: Skill | null = null
    try {
      const decoded = Skill.decode(answer)
      if (decoded.id && (!form.opened || decoded.id === form.opened.id)) saved = decoded
    } catch {
      /* The list that follows has it. */
    }
    if (saved !== null && this.view === view && this.known) this.keep(saved)
    if (saved && this.view === view) void this.read()
    return saved
  }

  private keep(saved: Skill): void {
    if (this.list.some((s) => s.id === saved.id && s.updatedAt >= saved.updatedAt)) return
    this.reads.told()
    this.list = [...this.list.filter((s) => s.id !== saved.id), saved]
    this.changed()
  }

  /** The latest first. The history is the admins': for anyone else nothing is asked. */
  async versions(id: string, admin: boolean): Promise<SkillVersion[]> {
    if (!admin) return []
    return SkillVersion.list((await this.request('skillVersions', { skillId: id })) ?? null).sort((a, b) => b.at - a.at)
  }

  archive(s: Skill, archived: boolean): Promise<SkillChange> {
    return this.change(s, () => this.request('archiveSkill', skillParams.archive(s, archived)),
      (now) => now !== undefined && (now.state === 'archived') === archived)
  }
  remove(s: Skill): Promise<SkillChange> {
    return this.change(s, () => this.request('removeSkill', skillParams.remove(s)), (now) => now === undefined)
  }
  restore(s: Skill, v: SkillVersion): Promise<SkillChange> {
    // Not its name, which stays when another skill took the old one.
    return this.change(s, () => this.request('restoreSkill', skillParams.restore(s, v)),
      (now) => now !== undefined && now.description === v.description && now.body === v.body)
  }

  /**
   * One at a time to each skill. It stays taken until the list is here again: until then the revision
   * on screen is the one from before, and the server would refuse a second change over it.
   * `made`: the skill in that list is as this change leaves it, for when the answer itself was lost.
   */
  private async change(s: Skill, go: () => Promise<unknown>, made: (now: Skill | undefined) => boolean): Promise<SkillChange> {
    if (this.changing.has(s.id)) return { kind: 'busy' }
    this.changing.add(s.id)
    try {
      const end = await go().then(
        (): SkillChange => ({ kind: 'done' }),
        (error: unknown): SkillChange => ({ kind: 'failed', error })
      )
      const read = await this.read()
      if (end.kind !== 'failed' || refused(end.error) || !read) return end
      const now = this.list.find((x) => x.id === s.id)
      return now?.updatedAt !== s.updatedAt && made(now) ? { kind: 'done' } : end
    } finally {
      this.changing.delete(s.id)
    }
  }
}

/** Why a form is still open after a save, for the person who wrote it. What is written stays in every case. */
export type SkillNotice =
  /** The skill has another version, `now`: they may see it, and save over it. */
  | { readonly kind: 'changed'; readonly now: Skill }
  /** The skill was deleted. */
  | { readonly kind: 'gone' }
  /** The server's no. */
  | { readonly kind: 'refused'; readonly error: unknown }
  /** No matching receipt or revision has been confirmed. */
  | { readonly kind: 'lost' }
  /** The answer was lost, and so was the look at the server: it may be there. */
  | { readonly kind: 'unsure' }
  | { readonly kind: 'recovered' }
  | { readonly kind: 'occupied' }
  | { readonly kind: 'storage' }

/** What came of a read, or false when it takes longer than this. */
const within = (ms: number, read: Promise<boolean>): Promise<boolean> =>
  new Promise((done) => {
    const late = setTimeout(() => done(false), ms)
    void read.then((came) => {
      clearTimeout(late)
      done(came)
    })
  })

const written = ({ name, description, body, agents }: SkillForm): SkillWords =>
  ({ kind: 'skill', name, description, body, agents: [...agents] })

export class SkillDesk {
  static readonly LOOK = 5000
  form: SkillForm
  notice: SkillNotice | null = null
  busy = false
  readonly draft: DraftForm

  constructor(
    private readonly book: SkillBook,
    existing: Skill | null,
    private readonly changed: () => void = () => {},
    drafts = new FormDrafts({ serves: () => false, request: async () => null }),
  ) {
    this.draft = drafts.form('skill', existing?.id ?? null)
    const d = this.draft.get()
    this.form = SkillForm.of(existing)
    if (d?.current.kind === 'skill') {
      this.form = SkillForm.of(existing?.copy({ updatedAt: d.revision }) ?? null).with(d.current)
      if (existing && (d.conflict || existing.updatedAt !== d.revision)) this.notice = { kind: 'changed', now: existing }
      else this.notice = { kind: d.pending ? 'unsure' : 'recovered' }
    }
  }

  get choice() {
    return this.draft.choice(written(this.form))
  }

  edit(write: (form: SkillForm) => SkillForm): void {
    if (!this.draft.valid()) return
    this.form = write(this.form)
    this.draft.edit(written(this.form))
    this.changed()
  }

  async save(intent: Intent = 'save'): Promise<boolean> {
    if (this.busy || !this.draft.valid()) return false
    if (this.draft.get()?.conflict && intent === 'save') return false
    if (this.form.opened && this.book.standing === 'here' && !this.book.skills.some(s => s.id === this.form.opened?.id)) {
      this.notice = { kind: 'gone' }
      this.changed()
      return false
    }
    this.busy = true
    this.changed()
    try {
      const notice = await this.send(intent)
      if (!this.draft.valid()) return false
      this.notice = notice
      if (!notice) this.draft.discard()
      return !notice
    } finally {
      this.busy = false
      if (this.draft.valid()) this.changed()
    }
  }

  async saveOver(): Promise<boolean> {
    if (this.busy || this.notice?.kind !== 'changed' || !this.draft.valid()) return false
    this.form = this.form.over(this.notice.now)
    this.draft.bind(this.notice.now.id, written(this.form), this.notice.now.updatedAt, false)
    return this.save()
  }

  private async look(): Promise<readonly Skill[] | null> {
    return await within(SkillDesk.LOOK, this.book.read()) ? this.book.skills : null
  }

  private async check(intent: Intent): Promise<SkillNotice | 'save' | 'resend' | null> {
    const sent = this.draft.get()?.sent
    if (sent?.kind !== 'skill') return { kind: 'unsure' }
    const result = await this.draft.check(intent, () => this.look(), item => SkillForm.of(null).with(sent).isIn(item))
    if (!this.draft.valid()) return { kind: 'unsure' }
    switch (result.action) {
      case 'occupied': return { kind: 'occupied' }
      case 'clear': return { kind: 'unsure' }
      case 'save': case 'resend': return result.action
      case 'done': return null
      case 'edit': {
        const { item, conflict } = result
        if (this.draft.occupied(item.id)) return { kind: 'occupied' }
        this.form = this.form.over(item)
        this.draft.bind(item.id, written(this.form), item.updatedAt, conflict)
        return conflict ? { kind: 'changed', now: item } : { kind: 'recovered' }
      }
      case 'unknown': {
        if (!result.read) return { kind: 'unsure' }
        return this.why()
      }
    }
  }

  private async send(intent: Intent): Promise<SkillNotice | null> {
    let clientId: string | null = null
    if (this.draft.get()?.pending) {
      const result = await this.check(intent)
      if (result === 'resend') clientId = this.draft.get()?.clientId ?? null
      else if (result !== 'save') return result
    } else if (intent === 'check') return this.notice
    if (!this.draft.valid()) return { kind: 'unsure' }
    if (!this.form.opened && !clientId) {
      try { clientId = await this.draft.begin() }
      catch (error) { return refused(error) ? { kind: 'refused', error } : { kind: 'unsure' } }
    }
    if (!this.draft.valid()) return { kind: 'unsure' }
    const { form } = this
    if (intent === 'retry' && this.draft.choice(written(form)) !== 'retry') return { kind: 'unsure' }
    const stored = intent === 'retry' ? this.draft.retain() :
      this.draft.send(written(form), clientId, { revision: form.opened?.updatedAt ?? 0 })
    if (!this.draft.valid()) return { kind: 'unsure' }
    if (!stored) return { kind: 'storage' }
    try {
      const saved = await this.book.save(form, clientId)
      if (!this.draft.valid()) return { kind: 'unsure' }
      if (!saved) throw new Error('Missing skill')
      if (this.form.same(form)) return null
      if (this.draft.occupied(saved.id)) {
        this.draft.identify(saved.id)
        return { kind: 'occupied' }
      }
      const conflict = !form.isIn(saved)
      this.form = this.form.over(saved)
      this.draft.bind(saved.id, written(this.form), saved.updatedAt, conflict)
      return conflict ? { kind: 'changed', now: saved } : { kind: 'recovered' }
    } catch (error) {
      if (!this.draft.valid()) return { kind: 'unsure' }
      if (this.draft.refused(error)) {
        if (form.opened && await this.look() && this.draft.valid()) return this.why(error)
        return { kind: 'refused', error }
      }
      const checked = await this.check('check')
      return typeof checked === 'string' ? { kind: 'unsure' } : checked
    }
  }

  private why(error?: unknown): SkillNotice {
    const { opened } = this.form
    const now = opened && this.book.skills.find(s => s.id === opened.id)
    if (now === undefined) return { kind: 'gone' }
    if (now !== null && now.updatedAt !== opened?.updatedAt) return { kind: 'changed', now }
    return error ? { kind: 'refused', error } : { kind: 'lost' }
  }
}
