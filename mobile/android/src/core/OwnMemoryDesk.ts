import type { InviteLine } from './InviteDesk'
import { Unconfirmed } from './Unconfirmed'

/** What this person writes for the agents to remember about them, each saved once (Unconfirmed.ts). (OwnMemoryDesk.swift) */
export class OwnMemoryDesk {
  private readonly unconfirmed = new Unconfirmed()

  constructor(private readonly line: InviteLine) {}

  /** Throws what the server refused, or that no answer came. The server drops the spaces around it: they make no other. */
  async add(text: string): Promise<void> {
    await this.unconfirmed.send(text.trim(), (clientId) => this.line.request('addMemory', { scope: 'me', text, clientId }))
  }

  /** Signed out: nothing of what was sent stays, and what is on its way leaves nothing. */
  left(): void {
    this.unconfirmed.left()
  }
}
