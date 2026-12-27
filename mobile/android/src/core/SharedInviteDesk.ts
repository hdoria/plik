import { MadeInvite, refused } from "./InviteDesk";
import type { InviteLine } from "./InviteDesk";
import { NewInvite, inviteLink } from "./Invites";
import type { InviteChoices, InviteDraft, InviteRights } from "./Invites";
import { Reread } from "./Reread";
import { SharedInviteState } from "./SharedInvites";
import type { SharedInvite } from "./SharedInvites";

/** Why a link can't be made now: what the person may do changed, what they picked is gone, this server sends no email, or no one knows yet what link is there. */
export type SharedInviteBlock = "choices" | "mail" | "rights" | "unread";

/** What the sheet shows, as of an invite for one person (InviteFace). */
export type SharedInviteFace = "form" | "taken" | "waiting" | MadeInvite;

/** How turning it off ended. `unsure`: the answer never came, and what is there now doesn't show it off, or can't be read. */
export type TurnedOff = "done" | "unsure";

/**
 * The link that lets several people in: what became of the last one, making another and turning it off. The owner's and
 * administrators' alone. The screens draw what it says; `changed` tells them to. (SharedInviteDesk.swift)
 */
export class SharedInviteDesk {
  /** As the server last said it; null until it does, and when it says no. */
  state: SharedInviteState | null = null;
  /** The last reading failed. */
  lost = false;
  /** One is on its way. */
  sending = false;
  /** The answer to the last one never came: it may have been made, and the link of now may be it. */
  unsure = false;
  /** The link is being turned off. */
  closing = false;

  private ready: MadeInvite | null = null;
  /** The link made went with the right to make it. */
  private taken = false;
  private rights: InviteRights | null = null;
  private reads = new Reread();
  private reading: Promise<void> = Promise.resolve();
  /** Goes up when the person signs out: an answer asked before is no one's. */
  private session = 0;

  private readonly changed: () => void;
  private readonly line: InviteLine;
  private readonly origin: string;

  constructor(
    line: InviteLine,
    origin: string,
    changed: () => void = () => {}
  ) {
    this.line = line;
    this.origin = origin;
    this.changed = changed;
  }

  get face(): SharedInviteFace {
    if (this.taken) {
      return "taken";
    }
    if (this.ready === null) {
      return "form";
    }
    return this.rights === null ? "waiting" : this.ready;
  }

  /** What the person may do now; null while no one knows. Who may no longer know of the link is left with nothing of it. */
  follow(rights: InviteRights | null): void {
    const { face, lost, state } = this;
    this.rights = rights;
    if (rights?.shares === false) {
      this.state = null;
      this.lost = false;
    }
    this.loseLink();
    // The screen tells it at each drawing: one with nothing new asks for no other.
    if (this.face !== face || this.state !== state || this.lost !== lost) {
      this.changed();
    }
  }

  /** The link just made, once they could no longer make it: the server turned it off. */
  private loseLink(): void {
    const { ready, rights } = this;
    if (ready !== null && rights !== null && !this.makes(rights)) {
      this.ready = null;
      this.taken = true;
    }
  }

  private makes(rights: InviteRights): boolean {
    return rights.shares && rights.issues;
  }

  blocked(
    draft: InviteDraft,
    opened: InviteRights,
    now: InviteRights | null,
    here: InviteChoices
  ): SharedInviteBlock | null {
    if (now === null || now.role !== opened.role || !this.makes(now)) {
      return "rights";
    }
    if (this.state === null) {
      return "unread";
    }
    if (!this.state.available) {
      return "mail";
    }
    return draft.forSeveral.stale(here) ? "choices" : null;
  }

  /**
   * The link, now in `face`, or null when nothing was sent or no one knows if it was made (`unsure`). `seen`: the one on
   * the person's screen, the only one this may take the place of. Throws the server's no, with the link of now read.
   */
  async make(
    draft: InviteDraft,
    opened: InviteRights,
    now: InviteRights | null,
    here: InviteChoices,
    seen: SharedInvite | null
  ): Promise<MadeInvite | null> {
    if (
      this.sending ||
      this.face !== "form" ||
      this.blocked(draft, opened, now, here) !== null
    ) {
      return null;
    }
    const { session } = this;
    const asked = draft.forSeveral;
    const { access, teams } = asked.params(opened);
    this.sending = true;
    this.unsure = false;
    this.changed();
    try {
      const answer = NewInvite.decode(
        await this.line.request("createSharedInvite", {
          ...(access === undefined ? {} : { access }),
          ...(teams === undefined ? {} : { teams }),
          ...(seen === null ? {} : { replaces: seen.id }),
        })
      );
      if (session !== this.session) {
        return null;
      }
      const link = inviteLink(this.origin, answer.code);
      if (link === null) {
        throw new Error("no link");
      }
      const summary = asked.summary(opened, here.teams);
      this.ready = new MadeInvite(1, answer.id, link, "", "", null, summary);
      this.loseLink();
      this.sending = false;
      this.changed();
      return this.ready;
    } catch (error) {
      if (session !== this.session) {
        return null;
      }
      this.unsure = !refused(error);
      // Another may be there now: someone else's, or this one with its answer lost.
      await this.read();
      if (session !== this.session) {
        return null;
      }
      this.sending = false;
      this.changed();
      if (refused(error)) {
        throw error;
      }
      return null;
    }
  }

  /**
   * Turns off the link on screen, and reads what became of it. A no, or an answer that never came, says nothing by itself:
   * with no link there any more it is off. Otherwise it throws the no, and a lost answer leaves it in doubt. null when one
   * is on its way.
   */
  async turnOff(link: SharedInvite): Promise<TurnedOff | null> {
    if (this.closing) {
      return null;
    }
    const { session } = this;
    let failure: { readonly error: unknown } | null = null;
    this.closing = true;
    this.changed();
    try {
      await this.line.request("closeSharedInvite", { id: link.id });
    } catch (error) {
      failure = { error };
    }
    if (session !== this.session) {
      return null;
    }
    if (failure === null && this.state?.link?.id === link.id) {
      this.state = this.state.off;
    }
    await this.read();
    if (session !== this.session) {
      return null;
    }
    this.closing = false;
    this.changed();
    if (failure === null || this.state?.link === null) {
      return "done";
    }
    if (refused(failure.error)) {
      throw failure.error;
    }
    return "unsure";
  }

  /** What became of the link, one reading at a time: an answer from before the latest news is not shown. */
  read(): Promise<void> {
    if (this.rights?.shares !== true) {
      return Promise.resolve();
    }
    if (this.reads.ask()) {
      this.reading = this.readOnce();
    } else {
      this.reads.told();
    }
    return this.reading;
  }

  /** Signed out: nothing of the link stays, and what is on its way comes to nothing. */
  close(): void {
    this.session += 1;
    this.state = null;
    this.ready = null;
    this.rights = null;
    this.lost = false;
    this.sending = false;
    this.unsure = false;
    this.closing = false;
    this.taken = false;
    this.reads = new Reread();
    this.changed();
  }

  private async readOnce(): Promise<void> {
    const { session } = this;
    let said: SharedInviteState | null = null;
    let kept = false;
    try {
      said = SharedInviteState.decode(
        await this.line.request("sharedInvite", {})
      );
    } catch (error) {
      kept = !refused(error);
    }
    if (session !== this.session) {
      return;
    }
    const { again, keep } = this.reads.ended();
    if (keep && this.rights?.shares !== false) {
      this.lost = said === null;
      this.state = said ?? (kept ? this.state : null);
      this.changed();
    }
    if (again && this.reads.ask()) {
      await this.readOnce();
    }
  }
}
