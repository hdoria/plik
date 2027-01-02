import { type InviteLine, refused } from './InviteDesk'
import { type JSON, Decodable, DecodingError, keyed, lenient, listOf } from './Models'
import { Reread } from './Reread'

// The room the files of the chats take (docs/server.md, "The room for files"), as the page shows it (AttachmentRoom.tsx):
// everybody's for who runs the installation, who may free some of it, and each person's own. The server decides again on
// every call. None of it is kept on the phone: it names files, and who has how much. (FileRoom.swift)

/** How much of it is gone, never 100 while there is still some left. */
export const roomPercent = (used: number, limit: number): number => (used >= limit ? 100 : Math.floor((used / limit) * 100))

/** Files that whoever asked may take away at once. `mark` stands for exactly these: a confirmation brings it back. */
export class RoomPart {
  constructor(readonly bytes: number, readonly files: number, readonly mark: string) {}

  static decode(json: JSON): RoomPart {
    const c = keyed(json)
    const files = c.need('files', Decodable.double)
    if (files <= 0) throw new DecodingError('nothing to take away')
    return new RoomPart(c.need('bytes', Decodable.double), files, c.need('mark', Decodable.string))
  }
}

/** What one person could delete themselves, wherever it is. */
export class PersonRoom {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly used: number,
    readonly suspended: boolean,
    /** Of it, what is in conversations whoever asked doesn't read. null: nothing is. */
    readonly unseen: number | null,
    /** The same, when they may take it away. */
    readonly part: RoomPart | null
  ) {}

  static decode(json: JSON): PersonRoom {
    const c = keyed(json)
    return new PersonRoom(
      c.need('id', Decodable.string), c.need('name', Decodable.string), c.need('used', Decodable.double),
      c.bool('suspended', false), c.dbl('unseen'), c.maybe('part', RoomPart)
    )
  }
}

/** Everybody's, for who runs the installation. It names no file and no conversation. */
export class FileRoomReport {
  constructor(
    /** The most everybody's files may take, and one person's. */
    readonly limit: number,
    readonly personLimit: number,
    readonly used: number,
    /** When it was added up, by the server's clock. What arrived later never goes with what is confirmed. */
    readonly until: number,
    /** Who has any, the most first. */
    readonly people: readonly PersonRoom[],
    /** What nobody can delete on its own. */
    readonly team: number,
    readonly teamPart: RoomPart | null
  ) {}

  /** What is taken where files of this person, or with null the team's, may be: as much as before, when they only change hands. */
  among(person: Pick<PersonRoom, 'id'> | null): number {
    return person === null ? this.used : this.team + (this.people.find(({ id }) => id === person.id)?.used ?? 0)
  }

  static decode(json: JSON): FileRoomReport {
    const c = keyed(json)
    const until = c.need('until', Decodable.double)
    if (!Number.isSafeInteger(until)) throw new DecodingError('not a time')
    const team = keyed(c.need('team', Decodable.json))
    return new FileRoomReport(
      roomOf(c.need('limit', Decodable.double)), c.need('personLimit', Decodable.double), c.need('used', Decodable.double), until,
      c.need('people', lenient(PersonRoom.decode)), team.need('used', Decodable.double), team.maybe('part', RoomPart)
    )
  }
}

/** A message with files that count for whoever asked. */
export class LargestFiles {
  constructor(
    readonly messageId: string,
    readonly conversationId: string,
    readonly at: number,
    readonly bytes: number,
    readonly names: readonly string[],
    /** Who made them, when it was an agent: they go with the conversation. */
    readonly agentId: string | null
  ) {}

  static decode(json: JSON): LargestFiles {
    const c = keyed(json)
    return new LargestFiles(
      c.need('messageId', Decodable.string), c.need('conversationId', Decodable.string), c.need('at', Decodable.double),
      c.need('bytes', Decodable.double), c.need('names', listOf(Decodable.string)), c.str('agentId')
    )
  }
}

/** One's own, and the messages whose files take the most. */
export class MyFileRoom {
  constructor(readonly limit: number, readonly used: number, readonly largest: readonly LargestFiles[]) {}

  static decode(json: JSON): MyFileRoom {
    const c = keyed(json)
    return new MyFileRoom(roomOf(c.need('limit', Decodable.double)), c.need('used', Decodable.double), c.value('largest', [], lenient(LargestFiles.decode)))
  }
}

function roomOf(limit: number): number {
  if (limit <= 0) throw new DecodingError('there is no room')
  return limit
}

/** What is about to go, as it was when it was asked for. */
export interface RoomAsked {
  readonly part: RoomPart
  /** null: what only the team has. */
  readonly person: Pick<PersonRoom, 'id' | 'name'> | null
  readonly until: number
  /** What was taken then where these may be (`among`). */
  readonly among: number
  /** Until when whoever asked may still free it. */
  readonly leave: number
}

/**
 * What came of it. Busy: it wasn't sent. Kept: the answer was lost, and the files are still there. Stale: the person signed
 * out meanwhile, or lost the role before it was known, and there is no one to tell. Failed: the server's no, or nobody knows.
 */
export type RoomFreed =
  /** No files: there was nothing left of it. */
  | { readonly kind: 'done'; readonly bytes: number; readonly files: number }
  | { readonly kind: 'busy' | 'kept' | 'stale' }
  | { readonly kind: 'failed'; readonly error: unknown }

/** What came of it with the answer lost, by a report from after. null: that one doesn't settle it. */
function cameOf(report: FileRoomReport, { among, part: { bytes, files, mark }, person }: RoomAsked): RoomFreed | null {
  const theirs = person === null ? undefined : report.people.find(({ id }) => id === person.id)
  const now = person === null ? report.teamPart : theirs?.part
  if (now?.mark === mark) return { kind: 'kept' }
  const left = person === null ? report.team : (theirs?.unseen ?? 0)
  // With as much as before, they may only count for the team or for someone now, or be where whoever asked reads.
  return left === 0 && report.among(person) < among ? { kind: 'done', bytes, files } : null
}

/** Who asks the server, and for whom (the Store). */
export interface RoomLine extends InviteLine {
  readonly you: string | null
  readonly isAdmin: boolean
  serves(...need: string[]): boolean
}

/** What some screen shows now, as the server last said it. Out of every screen, nothing of it stays. */
class OnScreen<T> {
  private said: T | null = null
  private failed = false
  /** What is here isn't so any more, and waits only for what comes in its place. */
  private old = false
  private screens = 0
  private reads = new Reread()
  private reading: Promise<void> = Promise.resolve()

  constructor(private readonly may: () => boolean, private readonly fetch: () => Promise<T>, private readonly changed: () => void) {}

  /** Whoever is signed in may see it now. */
  get there(): boolean {
    return this.may()
  }

  /** null until the server says, and for whoever may not read it now. */
  get view(): T | null {
    return this.may() ? this.said : null
  }

  /** The last reading failed: what was said before stays, unless it is known to be old or the server said no to it. */
  get lost(): boolean {
    return this.may() && this.failed
  }

  /** A screen shows it, until what comes back is called. */
  show(): () => void {
    const leave = this.hold()
    void this.read()
    return leave
  }

  /** What is there now, read again for someone who waits for it, also with no screen left. null: it couldn't be read. */
  async now(): Promise<T | null> {
    const leave = this.hold()
    await this.doubt(true)
    const { view } = this
    leave()
    return view
  }

  /** Someone needs it, until what comes back is called. */
  private hold(): () => void {
    this.screens += 1
    let here = true
    return () => {
      if (!here) return
      here = false
      this.screens -= 1
      if (this.screens === 0) this.forget()
    }
  }

  /** Again. It ends when what is here is from after it was asked for. */
  read(): Promise<void> {
    if (this.screens > 0 && this.may() && this.reads.ask()) this.reading = this.take(this.reads)
    return this.reading
  }

  /** An answer on its way may be from before something that matters to it: it doesn't count. `old`: nor does what is here. */
  doubt(old = false): Promise<void> {
    if (!this.may()) {
      this.forget()
      return this.reading
    }
    this.reads.told()
    this.old ||= old
    return this.read()
  }

  /** Nothing of it stays, nor what is on its way. */
  forget(): void {
    this.said = null
    this.failed = this.old = false
    this.reads = new Reread()
    this.reading = Promise.resolve()
  }

  private async take(reads: Reread): Promise<void> {
    for (;;) {
      let found: T | null = null
      let failure: unknown = null
      try {
        found = await this.fetch()
      } catch (e) {
        failure = e ?? new Error()
      }
      if (reads !== this.reads) return
      const { keep, again } = reads.ended()
      if (keep) {
        this.failed = failure !== null
        if (!this.failed || this.old || refused(failure)) this.said = found
        this.old = false
        this.changed()
      }
      if (!again || !this.may() || !reads.ask()) return
    }
  }
}

/** The room for files on the screens now, and what is taken away to make some. (FileRoom.swift) */
export class FileRoomBook {
  /** Everybody's, for who runs the installation. */
  readonly all: OnScreen<FileRoomReport>
  /** One's own. */
  readonly mine: OnScreen<MyFileRoom>
  /** Some is on its way out. */
  private freeing = false
  /** Goes up when the person signs out: an answer asked before is no one's. */
  private session = 0
  /** Goes up when they may free no more: what was asked before is asked again, also if they may once more. */
  private leave = 0

  constructor(private readonly line: RoomLine, private readonly changed: () => void) {
    this.all = new OnScreen(
      () => line.you !== null && line.isAdmin && line.serves('attachmentRoom'),
      async () => FileRoomReport.decode((await line.request('attachmentRoom', {})) ?? null),
      changed
    )
    this.mine = new OnScreen(
      () => line.you !== null && line.serves('myAttachmentRoom'),
      async () => MyFileRoom.decode((await line.request('myAttachmentRoom', {})) ?? null),
      changed
    )
  }

  /** They may free some: how much of what, the server says in each part. */
  get frees(): boolean {
    return this.all.there && this.line.serves('releaseAttachmentRoom')
  }

  /** Some is on its way out, or what is left hasn't come yet. */
  get busy(): boolean {
    return this.freeing
  }

  /** What to confirm of a report on the screen. null: none of it is theirs to free. `person` null: what only the team has. */
  asks(report: FileRoomReport, person: PersonRoom | null): RoomAsked | null {
    const part = person === null ? report.teamPart : person.part
    return part === null || !this.frees || this.freeing ? null : { part, person, until: report.until, among: report.among(person), leave: this.leave }
  }

  /** It may still be confirmed: not after the person signed out, or lost the role, even if they have it again. */
  stands({ leave }: RoomAsked): boolean {
    return this.frees && leave === this.leave
  }

  /** Takes away what was confirmed, or nothing. One at a time, and the next only from what is left. */
  async free(asked: RoomAsked): Promise<RoomFreed> {
    if (this.freeing || !this.stands(asked)) return { kind: 'busy' }
    const { session } = this
    this.freeing = true
    this.changed()
    const end = await this.release(asked)
    if (session !== this.session) return { kind: 'stale' }
    if (end.kind === 'failed' && !refused(end.error)) {
      // It may have gone: what is there now says so, before anyone is told.
      const now = await this.all.now()
      if (session !== this.session) return { kind: 'stale' }
      this.freeing = false
      this.changed()
      return this.all.there ? ((now && cameOf(now, asked)) ?? end) : { kind: 'stale' }
    }
    // Also after a no: it may not be what it was.
    void this.all.doubt(true).then(() => {
      if (session !== this.session) return
      this.freeing = false
      this.changed()
    })
    return end
  }

  /** Who may read and free it may have changed (a snapshot came, or the people did): an answer from before doesn't count. */
  doubt(): void {
    if (!this.frees) this.leave += 1
    void this.all.doubt()
    void this.mine.doubt()
    this.changed()
  }

  /** Signed out: nothing stays, nor what is still on its way. */
  left(): void {
    this.session += 1
    this.leave += 1
    this.freeing = false
    this.all.forget()
    this.mine.forget()
    this.changed()
  }

  private async release({ part: { mark }, person, until }: RoomAsked): Promise<RoomFreed> {
    try {
      const c = keyed((await this.line.request('releaseAttachmentRoom', { until, mark, ...(person !== null && { personId: person.id }) })) ?? null)
      return { kind: 'done', bytes: c.need('bytes', Decodable.double), files: c.need('files', Decodable.double) }
    } catch (error) {
      return { kind: 'failed', error }
    }
  }
}
