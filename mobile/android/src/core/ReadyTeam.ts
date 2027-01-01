import { FilePreview, type Imported } from './AgentTransfer'
import { type InviteLine, refused } from './InviteDesk'
import { DecodingError, type JSON, num, obj, str } from './Models'

// The team of agents that came with the installation, for its owner (docs/first-setup.md, "A team that came with the
// installation"). The server keeps the file, and the phone only its id: what goes back is what was seen. (ReadyTeam.swift)

/** The file that waits, by its `id`: what it brings, or why it can't come in now. */
export class ReadyTeam {
  readonly refused!: string | null

  constructor(readonly id: string, readonly preview: FilePreview | null, refused: string | null) {
    // It may name what is in the file: out of what a log or JSON.stringify writes.
    Object.defineProperty(this, 'refused', { value: refused, enumerable: false })
  }

  /** Null when none waits. Bringing it takes all of the file, so a preview that doesn't say its routines and channels is no preview. */
  static decode(json: JSON | null): ReadyTeam | null {
    if (json === null) return null
    const o = obj(json)
    const id = str(o?.id)
    if (o === undefined || id === undefined || id.length === 0) throw new DecodingError('not a team')
    if (o.preview === undefined || o.preview === null) {
      const why = str(o.refused)
      if (why === undefined) throw new DecodingError('neither a preview nor why')
      return new ReadyTeam(id, null, why)
    }
    const preview = FilePreview.decode(o.preview)
    if (preview.team === null || preview.agents.length === 0) throw new DecodingError('not all of the file')
    return new ReadyTeam(id, preview, null)
  }
}

/** The first of the team, and how many came with it. */
export interface Brought {
  readonly agents: readonly Imported[]
  readonly channels: number
  readonly routines: number
}

/** Null: nothing waited any more, as when another device chose first. */
function brought(json: JSON | null): Brought | null {
  if (json === null) return null
  const o = obj(json)
  if (!Array.isArray(o?.agents)) throw new DecodingError('not a list')
  const agents = o.agents.map((one) => {
    const id = str(obj(one)?.id)
    const name = str(obj(one)?.name)
    if (id === undefined || name === undefined) throw new DecodingError('not an agent')
    return { id, name }
  })
  return { agents, channels: num(o.channels) ?? 0, routines: num(o.routines) ?? 0 }
}

export type TeamChoice = 'bring' | 'refuse'

/** The team that waits and what its owner does about it, once: what was seen comes in, all of it, or is turned down. */
export class ReadyTeamDesk {
  team: ReadyTeam | null = null
  reading = false
  /** The choice on its way. */
  choosing: TeamChoice | null = null
  /** The answer to this choice never came, nor what waits since: nothing else is asked until that is read (`read`). */
  unsure: TeamChoice | null = null
  /** Nothing waits any more: what came in by this phone, or null when it was turned down or chosen elsewhere. */
  over: { readonly brought: Brought | null } | null = null

  /** Goes up at each reading, and as it closes: an answer to the one before is no one's. */
  private turn = 0
  private closed = false

  constructor(private readonly line: InviteLine, private readonly changed: () => void = () => {}) {}

  /** What waits now. Throws the server's reason, or that there was no answer. */
  async read(): Promise<void> {
    if (this.closed || this.choosing !== null || this.over !== null) return
    const turn = (this.turn += 1)
    this.reading = true
    this.changed()
    try {
      const team = await this.waiting()
      if (turn === this.turn) this.shows(team)
    } catch (e) {
      if (turn === this.turn) throw e
    } finally {
      if (turn === this.turn) {
        this.reading = false
        this.changed()
      }
    }
  }

  /** Brings in the one that was read, by its `id`. Throws the server's no, or that there was no answer and it still waits. */
  async bring(id: string): Promise<void> {
    if (this.team?.preview == null) return
    await this.choose('bring', id, async () => brought(await this.line.request('bringReadyTeam', { id })))
  }

  /** Turns down the one that was read: the server deletes the file. Throws as `bring` does. */
  async refuse(id: string): Promise<void> {
    await this.choose('refuse', id, async () => {
      await this.line.request('refuseReadyTeam', { id })
      return null
    })
  }

  /** Signed out, or no longer theirs to choose: nothing stays, and what is on its way comes to nothing. */
  close(): void {
    this.closed = true
    this.turn += 1
    this.team = null
    this.reading = false
    this.choosing = this.unsure = null
    this.changed()
  }

  private async waiting(): Promise<ReadyTeam | null> {
    return ReadyTeam.decode(await this.line.request('readyTeam', {}))
  }

  private shows(team: ReadyTeam | null): void {
    this.team = team
    this.unsure = null
    if (team === null) this.over = { brought: null }
  }

  private async choose(what: TeamChoice, id: string, send: () => Promise<Brought | null>): Promise<void> {
    const { turn } = this
    // Another may have come by now that isn't drawn yet: it has to be read first.
    if (this.closed || this.team?.id !== id || this.reading || this.choosing !== null || this.unsure !== null || this.over !== null) return
    this.choosing = what
    this.changed()
    try {
      const came = await send()
      if (turn === this.turn) this.over = { brought: came }
    } catch (e) {
      if (turn !== this.turn) return
      // A no or no answer, it may be another file by now, or nothing, when the choice did get there.
      try {
        const now = await this.waiting()
        if (turn !== this.turn) return
        this.shows(now)
      } catch {
        if (turn !== this.turn) return
        if (!refused(e)) {
          this.unsure = what
          return
        }
      }
      if (this.over === null) throw e
    } finally {
      if (turn === this.turn) {
        this.choosing = null
        this.changed()
      }
    }
  }
}
