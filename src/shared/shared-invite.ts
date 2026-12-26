// The link that lets several people in (docs/adr/0020-link-de-convite-geral.md),
// as Pessoas e papéis shows it to the owner and admins. Never its code: that is
// said once, to whoever made it.
import type { PersonAccess } from "./types";

// The most people one link lets in.
export const SHARED_INVITE_MOST = 100;

// Why a link stopped before its time. maker: whoever made it may no longer
// invite. person-gone: someone was removed, was suspended or left, and may hold
// it. restored: the installation came back from a copy.
export const SHARED_INVITE_ENDS = [
  "maker",
  "off",
  "person-gone",
  "replaced",
  "restored",
] as const;
export type SharedInviteEnd = (typeof SHARED_INVITE_ENDS)[number];

export interface SharedInvite {
  createdAt: number;
  createdBy: string;
  expiresAt: number;
  id: string;
  joined: number;
  // Whether whoever joins sees only what was picked.
  picked: boolean;
  // stale: something it gives is no longer here, so it lets nobody in.
  status: "expired" | "full" | "open" | "stale";
  // The names of the teams it puts whoever joins in.
  teams: string[];
}

export interface SharedInviteState {
  // Whether this server can let someone in by a link: it must send email.
  available: boolean;
  // The last one, when it stopped by itself and no other was made since.
  ended?: { at: number; why: SharedInviteEnd };
  link?: SharedInvite;
}

export interface NewSharedInvite {
  access?: PersonAccess;
  // The link on the screen of whoever asks, which this one turns off. Another
  // may have been made meanwhile, and that one is never turned off unseen.
  replaces?: string;
  teams?: string[];
}
