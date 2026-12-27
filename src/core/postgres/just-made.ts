// The invites made in the last seconds, by what was asked, so the same request
// sent twice reads the same answer (docs/adr/0013). A code is told once and the
// database has only its hash, so these stay in this process, and go by
// themselves. After a restart the second one is refused, as any other.
import { SECOND_CLICK_MS, isSecondClick } from "./device-keys";
import type { NewInvite } from "./invite-email";

export class JustMade {
  readonly #made = new Map<string, { at: number; invite: NewInvite }>();

  // Kept before the invite is committed. Whoever reads it looks for the invite
  // in the database too.
  keep(asked: string, invite: NewInvite, now: number): void {
    const made = { at: now, invite };
    this.#made.set(asked, made);
    setTimeout(() => {
      if (this.#made.get(asked) === made) {
        this.#made.delete(asked);
      }
    }, SECOND_CLICK_MS).unref();
  }

  same(asked: string, now: number): NewInvite | undefined {
    const made = this.#made.get(asked);
    return made && isSecondClick(made.at, now) ? made.invite : undefined;
  }
}
