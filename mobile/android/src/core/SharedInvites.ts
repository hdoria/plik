import { Decodable, type JSON, keyed, obj } from "./Models";

// The link that lets several people in (docs/adr/0020-link-de-convite-geral.md), as Pessoas shows it to the owner and
// administrators. Never its code: that is only in the answer that made it. (SharedInvites.swift)

/** The most people one link lets in (src/shared/shared-invite.ts). */
export const SHARED_INVITE_MOST = 100;

/** stale: something it gives is no longer here. One this app doesn't know lets nobody in, as far as it can tell. */
export type SharedInviteStatus = "expired" | "full" | "open" | "stale";

/** Why a link stopped by itself: the other ends are something someone asked for. */
export type SharedInviteStop = "maker" | "person-gone" | "restored";

const statusOf = (v: string | null): SharedInviteStatus =>
  v === "expired" || v === "full" || v === "open" ? v : "stale";

const stopOf = (v: string | null): SharedInviteStop | null =>
  v === "maker" || v === "person-gone" || v === "restored" ? v : null;

export class SharedInvite {
  private constructor(
    readonly id: string,
    readonly createdBy: string,
    readonly expiresAt: number,
    /** How many people came in by it. */
    readonly joined: number,
    /** Whoever joins sees only what was picked. */
    readonly picked: boolean,
    readonly status: SharedInviteStatus,
    /** The names of the teams it puts whoever joins in. */
    readonly teams: readonly string[]
  ) {}

  static decode(json: JSON): SharedInvite {
    const c = keyed(json);
    return new SharedInvite(
      c.need("id", Decodable.string),
      c.str("createdBy", ""),
      c.dbl("expiresAt", 0),
      c.dbl("joined", 0),
      c.bool("picked", false),
      statusOf(c.str("status")),
      c.strs("teams")
    );
  }
}

export class SharedInviteState {
  private constructor(
    /** This server can let someone in by a link: it sends email. */
    readonly available: boolean,
    /** Why the last one stopped by itself, while no other was made since. */
    readonly ended: SharedInviteStop | null,
    readonly link: SharedInvite | null
  ) {}

  /** The same with its link turned off. */
  get off(): SharedInviteState {
    return new SharedInviteState(this.available, null, null);
  }

  static decode(json: JSON): SharedInviteState {
    const c = keyed(json);
    const link = obj(json)?.link ?? null;
    const ended = obj(json)?.ended ?? null;
    return new SharedInviteState(
      c.need("available", Decodable.bool),
      ended === null ? null : stopOf(keyed(ended).str("why")),
      link === null ? null : SharedInvite.decode(link)
    );
  }
}
