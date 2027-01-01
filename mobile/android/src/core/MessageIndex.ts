import { type Artifact, Message, deepEqual } from './Models'

class Group {
  readonly ids: string[] = []
  latest: string | null = null
  at = Number.NEGATIVE_INFINITY

  append(m: Message): void {
    this.ids.push(m.id)
    if (m.at > this.at) { this.latest = m.id; this.at = m.at }
  }
}

/** Keep ids, not copies of the text: a change replaces a message in one place. */
export class MessageIndex {
  private readonly conversations = new Map<string, Group>()
  private readonly threads = new Map<string, Group>()
  /** The messages that bring files, for `files` not to look at all the others. */
  private readonly bringing = new Set<string>()
  private brought: readonly Artifact[] | null = null

  constructor(private readonly byId = new Map<string, Message>()) {
    for (const m of byId.values()) {
      this.append(m)
      if (m.attachments.length > 0) this.bringing.add(m.id)
    }
  }

  get messages(): ReadonlyMap<string, Message> { return this.byId }

  /** The files of the messages here, the last message first. The same list until one of them comes, changes or goes. */
  get files(): readonly Artifact[] {
    return this.brought ??= [...this.bringing]
      .flatMap((id) => this.byId.get(id) ?? [])
      .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
      .flatMap((m) => m.attachments)
  }

  private append(m: Message): void {
    let conversation = this.conversations.get(m.conversationId)
    if (!conversation) this.conversations.set(m.conversationId, conversation = new Group())
    conversation.append(m)
    if (m.threadId !== null) {
      let thread = this.threads.get(m.threadId)
      if (!thread) this.threads.set(m.threadId, thread = new Group())
      thread.append(m)
    }
  }

  put(m: Message): void {
    const old = this.byId.get(m.id)
    this.byId.set(m.id, m)
    if (m.attachments.length > 0) this.bringing.add(m.id)
    else this.bringing.delete(m.id)
    if (!deepEqual(old?.attachments ?? [], m.attachments)) this.brought = null
    if (!old) { this.append(m); return }
    // A correction can move a reply or change which message is newest.
    if (old.conversationId !== m.conversationId || old.threadId !== m.threadId || old.at !== m.at) {
      this.brought = null
      this.conversations.clear()
      this.threads.clear()
      for (const item of this.byId.values()) this.append(item)
    }
  }

  /** Deleted for good, with whatever else went with them. */
  remove(ids: readonly string[]): void {
    let had = false
    for (const id of ids) {
      had = this.byId.delete(id) || had
      if (this.bringing.delete(id)) this.brought = null
    }
    if (!had) return
    this.conversations.clear()
    this.threads.clear()
    for (const item of this.byId.values()) this.append(item)
  }

  private latest(group: Group | undefined): Message | null {
    return group?.latest != null ? this.byId.get(group.latest) ?? null : null
  }

  last(id: string): Message | null { return this.latest(this.conversations.get(id)) }
  lastAt(id: string): number { return this.conversations.get(id)?.at ?? 0 }
  replies(root: string): number { return this.threads.get(root)?.ids.length ?? 0 }
  lastReply(root: string): Message | null { return this.latest(this.threads.get(root)) }

  private ordered(group: Group | undefined, flat: boolean): Message[] {
    const result: Message[] = []
    for (const id of group?.ids ?? []) {
      const m = this.byId.get(id)
      if (m && (flat || m.threadId === null)) result.push(m)
    }
    return result.sort((a, b) => a.at - b.at)
  }

  timeline(id: string, flat: boolean): Message[] { return this.ordered(this.conversations.get(id), flat) }
  thread(root: string): Message[] { return this.ordered(this.threads.get(root), true) }
  /**
   * What the screen of a conversation shows, or of one of its threads: the first message and its replies. Without that
   * message there is nothing to show, and the conversation never takes the thread's place.
   */
  rows(id: string, rootId: string | null, flat: boolean): Message[] {
    if (rootId === null) {
      const rows = this.timeline(id, flat)
      return flat ? rows.filter(m => m.threadId === null || this.messages.get(m.threadId)?.threadArchivedAt == null) : rows
    }
    const root = this.messages.get(rootId)
    return root === undefined || root.conversationId !== id ? [] : [root, ...this.thread(rootId)]
  }
}
