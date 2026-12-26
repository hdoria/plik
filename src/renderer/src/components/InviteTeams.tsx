// The teams a new member's invite puts them in (docs/postgres-teams.md): only those
// the reader may add people to. The server decides again when the invite is made and
// when it is used.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import type { TeamView } from "../../../shared/teams";
import { call } from "../rpc";
import { onPostgres, serves } from "../served";
import { LoadFailed, LONG_LIST, SearchField } from "./AccessOrigins";
import { found } from "./teams-data";

export interface InviteTeams {
  flip: (id: string) => void;
  loading: boolean;
  // How many times they couldn't be read.
  lost: number;
  offered: readonly TeamView[];
  // In the order they are listed.
  picked: readonly TeamView[];
  retry: () => void;
}

export function useInviteTeams(): InviteTeams {
  const served = onPostgres() && serves("teams");
  const [offered, setOffered] = useState<readonly TeamView[]>();
  const [ids, setIds] = useState<readonly string[]>([]);
  const [lost, setLost] = useState(0);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = served;
    const read = async (): Promise<void> => {
      try {
        const teams = await call("teams");
        if (live) {
          setOffered(teams.filter((t) => t.right !== "read"));
          setLost(0);
        }
      } catch {
        if (live) {
          setLost((n) => n + 1);
        }
      }
    };
    if (served) {
      void read();
    }
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- another try reads again
  }, [served, tries]);
  return {
    flip: (id) => {
      setIds((now) =>
        now.includes(id) ? now.filter((x) => x !== id) : [...now, id]
      );
    },
    loading: served && offered === undefined && lost === 0,
    lost,
    offered: offered ?? [],
    picked: (offered ?? []).filter((t) => ids.includes(t.id)),
    retry: () => {
      setTries((n) => n + 1);
    },
  };
}

interface FieldProps {
  busy: boolean;
  // Whoever is invited will see everything, with a team or without one.
  seesAll: boolean;
  teams: InviteTeams;
}

function Offered({ busy, seesAll, teams }: FieldProps): ReactNode {
  const [q, setQ] = useState("");
  const { flip, offered, picked } = teams;
  const shown = offered.filter((t) => found(t.name, q) || picked.includes(t));
  return (
    <div className="field" role="group" aria-label={L("ui.teams.title")}>
      <span className="field__label">{L("ui.teams.title")}</span>
      {offered.length > LONG_LIST && (
        <SearchField
          label={L("ui.teams.searchTeams")}
          value={q}
          onChange={setQ}
        />
      )}
      <div className="people-roles__picks">
        {shown.map((t) => (
          <label className="check" key={t.id}>
            <input
              type="checkbox"
              checked={picked.includes(t)}
              disabled={busy}
              onChange={() => {
                flip(t.id);
              }}
            />
            <span style={{ overflowWrap: "anywhere" }}>{t.name}</span>
          </label>
        ))}
      </div>
      <span className="hint">
        {seesAll ? L("ui.invite.teamsSeesAll") : L("ui.invite.teamsHint")}
      </span>
    </div>
  );
}

export function InviteTeamsField(props: FieldProps): ReactNode {
  const { loading, lost, offered, retry } = props.teams;
  return (
    <>
      <LoadFailed lost={lost} name={L("ui.teams.title")} retry={retry} />
      {loading && (
        <p role="status" className="muted small">
          {L("ui.account.loading")}
        </p>
      )}
      {offered.length > 0 && <Offered {...props} />}
    </>
  );
}
