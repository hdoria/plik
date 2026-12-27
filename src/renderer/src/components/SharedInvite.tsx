// The link that lets several people in (docs/adr/0020-link-de-convite-geral.md),
// in Pessoas e papéis: what became of the last one, its form inside the window
// that invites, and the window with the link, which is shown once. Everything it
// says of a link is what the server kept, never what was typed.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { L, locale } from "../../../shared/lang";
import { SHARED_INVITE_MOST } from "../../../shared/shared-invite";
import type {
  SharedInvite,
  SharedInviteEnd,
  SharedInviteState,
} from "../../../shared/shared-invite";
import { radioKeys } from "../radio-keys";
import { readAgain } from "../read-again";
import { call } from "../rpc";
import { NoAnswer } from "../rpc-errors";
import { inviteLink, openDialog, toast, useStore } from "../store";
import { LoadFailed } from "./agent-answer";
import { confirmDialog } from "./Dialogs";
import { message } from "./Invite";
import { InviteTeamsField, useInviteTeams } from "./InviteTeams";
import { MemberAccessFields, useMemberAccess } from "./MemberAccess";
import { inTeams } from "./ready-invite";
import { RowAction } from "./RowAction";

export interface SharedLink {
  // How many times it couldn't be read since it last was.
  lost: number;
  // Whether this person may know of it. Who can't is told nothing.
  reads: boolean;
  reread: () => void;
  // Null until it is read, and once it can't be read any more.
  state: SharedInviteState | null;
}

const NOTHING_YET: Omit<SharedLink, "reads" | "reread"> = {
  lost: 0,
  state: null,
};
const noop = (): void => {
  // Nothing was asked.
};

// Read again when the invites or the people change: someone came in by it, it
// was turned off, or someone's removal turned it off.
export function useSharedInvite(reads: boolean): SharedLink {
  const people = useStore((s) => s.people);
  const invitesRev = useStore((s) => s.invitesRev);
  const [tries, setTries] = useState(0);
  const [read, setRead] = useState(NOTHING_YET);
  const reread = useCallback(() => {
    setTries((n) => n + 1);
  }, []);
  useEffect(() => {
    if (!reads) {
      return noop;
    }
    return readAgain(
      async () => await call("sharedInvite"),
      (state) => {
        setRead({ lost: 0, state });
      },
      (again, before, reason) => {
        // As the list of invites: the first one lost is not worth a word, and
        // what came before stays unless the server refused it.
        setRead((last) => ({
          lost: last.lost + (before > 0 || !again ? 1 : 0),
          state: reason instanceof NoAnswer ? last.state : null,
        }));
      }
    );
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each of these reads it again
  }, [reads, people, invitesRev, tries]);
  return { ...(reads ? read : NOTHING_YET), reads, reread };
}

const day = (at: number): string =>
  new Date(at).toLocaleDateString(locale(), {
    day: "2-digit",
    month: "2-digit",
  });

// Why it stopped by itself. The other ends are something someone asked for.
const ENDED: Partial<Record<SharedInviteEnd, () => string>> = {
  maker: () => L("ui.sharedInvite.endedMaker"),
  "person-gone": () => L("ui.sharedInvite.endedPersonGone"),
  restored: () => L("ui.sharedInvite.endedRestored"),
};

function StatusTag({ status }: Pick<SharedInvite, "status">): ReactNode {
  if (status === "open") {
    return <span className="tag">{L("ui.sharedInvite.open")}</span>;
  }
  const words = {
    expired: L("ui.peopleRoles.expired"),
    full: L("ui.sharedInvite.full"),
    stale: L("ui.sharedInvite.stale"),
  };
  return <span className="tag tag--warn">{words[status]}</span>;
}

// `sends`: whether the server sends email. Without it nobody comes in by a link that
// would still work.
function LinkRow({
  canCreate,
  link,
  names,
  onAnother,
  reread,
  sends,
}: {
  canCreate: boolean;
  link: SharedInvite;
  names: ReadonlyMap<string, string>;
  onAnother: () => void;
  reread: () => void;
  sends: boolean;
}): ReactNode {
  const waits = link.status === "open" && !sends;
  const [busy, setBusy] = useState(false);
  const by = names.get(link.createdBy);
  const turnOff = async (): Promise<void> => {
    const sure = await confirmDialog({
      body: L("ui.sharedInvite.turnOffBody"),
      confirm: L("ui.sharedInvite.turnOff"),
      danger: true,
      title: L("ui.sharedInvite.turnOffTitle"),
    });
    if (!sure) {
      return;
    }
    setBusy(true);
    try {
      await call("closeSharedInvite", { id: link.id });
    } catch (error) {
      toast(message(error));
    }
    // An answer that was lost says nothing of the link: the server does.
    reread();
    setBusy(false);
  };
  const says = [
    by === undefined ? "" : L("ui.people.byName", { name: by }),
    link.status === "expired"
      ? L("ui.sharedInvite.expiredOn", { day: day(link.expiresAt) })
      : L("ui.sharedInvite.worksUntil", { day: day(link.expiresAt) }),
    L("ui.sharedInvite.joined", {
      joined: link.joined,
      most: SHARED_INVITE_MOST,
    }),
    link.picked ? L("ui.invite.seesWhatYouPicked") : "",
    inTeams(link.teams),
  ];
  return (
    <div className="table">
      <div
        className="table__row people-roles__invite"
        data-testid="shared-invite"
      >
        <div className="person-row__who grow">
          <strong>{L("ui.sharedInvite.many")}</strong>
          <span className="muted small">
            {says.filter((part) => part !== "").join(" · ")}
          </span>
          {link.status === "stale" && (
            <span className="small">{L("ui.sharedInvite.staleHow")}</span>
          )}
          {waits && (
            <span className="small">{L("ui.sharedInvite.waitsHow")}</span>
          )}
        </div>
        <div className="people-roles__actions">
          <StatusTag status={waits ? "stale" : link.status} />
          {canCreate && (
            <RowAction
              disabled={busy}
              icon="retry"
              label={L("ui.invite.makeAnotherLink")}
              name={L("ui.invite.makeAnotherLinkFor", {
                name: L("ui.sharedInvite.many"),
              })}
              onClick={onAnother}
            />
          )}
          <RowAction
            danger
            disabled={busy}
            icon="x"
            label={L("ui.sharedInvite.turnOff")}
            name={L("ui.sharedInvite.turnOffMany")}
            onClick={() => {
              void turnOff();
            }}
          />
        </div>
      </div>
    </div>
  );
}

export function SharedInviteStatus({
  canCreate,
  names,
  onAnother,
  shared: { lost, reads, reread, state },
}: {
  canCreate: boolean;
  // The people here, by id.
  names: ReadonlyMap<string, string>;
  onAnother: () => void;
  shared: SharedLink;
}): ReactNode {
  const why = state?.ended && ENDED[state.ended.why];
  if (!reads) {
    return null;
  }
  return (
    <>
      <LoadFailed lost={lost} name={L("ui.sharedInvite.many")} retry={reread} />
      {state?.available === false && (
        <p className="muted small">{L("ui.sharedInvite.needsEmail")}</p>
      )}
      {state?.link && (
        // Another link is another row: nothing under way passes to it.
        <LinkRow
          key={state.link.id}
          canCreate={canCreate && state.available}
          link={state.link}
          names={names}
          onAnother={onAnother}
          reread={reread}
          sends={state.available}
        />
      )}
      {why && (
        <p className="note" role="status">
          {why()}
        </p>
      )}
    </>
  );
}

// One person by their email, or a link for several.
export function InviteKind({
  busy,
  many,
  onPick,
}: {
  busy: boolean;
  many: boolean;
  onPick: (many: boolean) => void;
}): ReactNode {
  const kinds = [
    {
      hint: L("ui.sharedInvite.oneHint"),
      label: L("ui.sharedInvite.one"),
      picks: false,
    },
    {
      hint: L("ui.sharedInvite.manyHint"),
      label: L("ui.sharedInvite.many"),
      picks: true,
    },
  ];
  return (
    <div className="field">
      <span className="field__label" id="invite-kind">
        {L("ui.sharedInvite.whom")}
      </span>
      <div
        className="choices invite-roles"
        role="radiogroup"
        {...radioKeys("picks")}
        aria-labelledby="invite-kind"
      >
        {kinds.map(({ hint, label, picks }) => (
          <button
            key={label}
            type="button"
            role="radio"
            aria-checked={many === picks}
            className={`choice ${many === picks ? "is-on" : ""}`}
            disabled={busy}
            onClick={() => {
              onPick(picks);
            }}
          >
            <b>{label}</b>
            <small>{hint}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

// The rest of the window that invites, for a link for several people.
export function SharedInviteForm({
  mayScope,
  onBusy,
  onClose,
  shared: { reread, state },
}: {
  mayScope: boolean;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  shared: SharedLink;
}): ReactNode {
  const scope = useMemberAccess();
  const teams = useInviteTeams();
  // The second of two quick clicks comes before the button is drawn disabled.
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const replaces = state?.link?.id;
  const disabled = busy || state === null || (mayScope && scope.stale);
  const working = (now: boolean): void => {
    sent.current = now;
    setBusy(now);
    onBusy(now);
  };
  const make = async (): Promise<void> => {
    if (disabled || sent.current) {
      return;
    }
    working(true);
    setError("");
    try {
      const { code } = await call("createSharedInvite", {
        ...(mayScope ? { access: scope.access } : {}),
        ...(replaces === undefined ? {} : { replaces }),
        ...(teams.picked.length > 0
          ? { teams: teams.picked.map(({ id }) => id) }
          : {}),
      });
      onClose();
      openDialog({ kind: "shared-invite-ready", link: inviteLink(code) });
    } catch (error_) {
      setError(message(error_));
      // Another link may be there now: someone else's, or this one with its
      // answer lost.
      reread();
      working(false);
    }
  };
  return (
    <>
      <p className="small modal__lead">{L("ui.sharedInvite.warning")}</p>
      {mayScope && (
        <MemberAccessFields
          scope={scope}
          busy={busy}
          teamed={teams.picked.some(
            (t) => t.agents.length > 0 || t.channels.length > 0
          )}
        />
      )}
      <InviteTeamsField
        teams={teams}
        busy={busy}
        seesAll={!mayScope || scope.draft.mode === "all"}
      />
      {replaces !== undefined && (
        <p className="muted small">{L("ui.sharedInvite.replaces")}</p>
      )}
      {error !== "" && (
        <p className="note note--error" role="alert">
          {error}
        </p>
      )}
      <footer className="modal__foot">
        <span className="grow" />
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={onClose}
        >
          {L("ui.invite.cancel")}
        </button>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={disabled}
          onClick={() => {
            void make();
          }}
        >
          {L("ui.sharedInvite.create")}
        </button>
      </footer>
    </>
  );
}
