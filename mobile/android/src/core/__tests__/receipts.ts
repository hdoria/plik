import { createHash } from 'node:crypto'
import type { JSON as Json } from '../Models'

export const digest = async (text: string): Promise<string> => createHash('sha256').update(text).digest('hex')
const no = (why: string, code?: string): Error => Object.assign(new Error(why), { offline: false, code })
const lost = (): Error => Object.assign(new Error('no answer'), { offline: true })

/** A server that keeps a receipt of what each id made, as PostgreSQL's does, or one from before them. */
export class ReceiptServer {
  readonly calls: [string, Record<string, Json>][] = []
  made: string[] = []
  knowsIds = true
  /** While it is set, an answer waits for it: what was asked is done already. */
  held: Promise<void> | null = null
  /** What becomes of the next ones, in order: made with the answer lost, or refused with nothing made. */
  next: ('lost' | 'refused' | 'failed' | null)[] = []
  private readonly receipts = new Map<string, { content: string; made: string }>()
  private count = 0

  request = async (method: string, params: Record<string, Json>): Promise<Json | null> => {
    this.calls.push([method, params])
    await Promise.resolve()
    const { clientId, ...content } = params
    const fate = this.next.shift()
    if (fate === 'refused') throw no('no room')
    const said = JSON.stringify([method, content])
    const before = this.knowsIds ? this.receipts.get(String(clientId)) : undefined
    const made = before?.made ?? `item-${++this.count}`
    if (before === undefined) {
      this.made.push(made)
      this.receipts.set(String(clientId), { content: said, made })
    } else if (before.content !== said) throw no('another content', 'conflict')
    else if (!this.made.includes(before.made)) throw no('gone', 'not-found')
    if (this.held !== null) await this.held
    if (fate === 'lost') throw lost()
    if (fate === 'failed') throw no('it broke', 'failed')
    return { id: made }
  }

  get ids(): Json[] {
    return this.calls.map(([, params]) => params.clientId!)
  }
}
