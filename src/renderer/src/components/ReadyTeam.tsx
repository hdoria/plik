// Agents that come in from a file on the owner's first setup (docs/first-setup.md):
// the team that came with the installation, or a file they picked in place of a
// job. All of it is on the screen before anything comes in. ReadyTeamNotice is for
// an owner who already has an agent, made on the phone app for example, which knows
// nothing of the team that waits.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { AgentFileImport } from "../../../shared/agent-transfer";
import { L } from "../../../shared/lang";
import type { ReadyTeam } from "../../../shared/ready-team";
import { confirmDialog } from "../confirm";
import { isRepeat } from "../repeat-click";
import { call } from "../rpc";
import {
  openSetupAgent,
  readyTeamGone,
  settleFirstSetup,
  toast,
  useStore,
  youPerson,
} from "../store";
import { Entering, Failure, imported, useShown } from "./AgentTransfer";
import type { AgentFilePicked } from "./AgentTransfer";
import { message } from "./Invite";
import { Modal } from "./Modal";
import { Question } from "./SetupQuestion";

// The team that waits, and what the owner does about it. `then`: with what came
// in; with nothing when it was turned down, or another page of theirs chose first.
// `onChoosing`: from the choice until the page knows what comes next.
const useReadyTeam = (
  then: (made?: AgentFileImport) => Promise<void> | void,
  onChoosing?: (choosing: boolean) => void
) => {
  const [team, setTeam] = useState<ReadyTeam>();
  const [error, setError] = useState<string | null>(null);
  const [doing, setDoing] = useState<"bringing" | "leaving" | null>(null);
  const shown = useShown();

  const settled = async (made?: AgentFileImport): Promise<void> => {
    readyTeamGone();
    await then(made);
  };
  const read = async (): Promise<void> => {
    const waiting = await call("readyTeam");
    if (waiting === null) {
      await settled();
    } else if (shown.current) {
      setTeam(waiting);
    }
  };
  const open = async (): Promise<void> => {
    setError(null);
    try {
      await read();
    } catch (error_) {
      setError(message(error_));
    }
  };
  useEffect(() => {
    const start = async (): Promise<void> => {
      try {
        await read();
      } catch (error_) {
        setError(message(error_));
      }
    };
    void start();
    // oxlint-disable-next-line react/exhaustive-deps, react/exhaustive-effect-dependencies -- once, as it opens
  }, []);

  // After an answer that failed or got lost, what waits is read again: it may be
  // another file now, or nothing, when the choice did get there.
  const choose = async (
    what: "bringing" | "leaving",
    send: () => Promise<void>
  ): Promise<void> => {
    setDoing(what);
    onChoosing?.(true);
    setError(null);
    try {
      await send();
    } catch (error_) {
      setError(message(error_));
      try {
        await read();
      } catch {
        // Still what is on the screen, with what went wrong.
      }
    }
    setDoing(null);
    onChoosing?.(false);
  };
  const bring = async (id: string): Promise<void> => {
    await choose("bringing", async () => {
      const made = await call("bringReadyTeam", { id });
      if (made !== null) {
        toast(imported(made), undefined, "ok");
      }
      await settled(made ?? undefined);
    });
  };
  const turnDown = async (id: string): Promise<void> => {
    const sure = await confirmDialog({
      body: L("ui.readyTeam.noBody"),
      confirm: L("ui.readyTeam.noConfirm"),
      danger: true,
      title: L("ui.readyTeam.noTitle"),
    });
    if (sure) {
      await choose("leaving", async () => {
        await call("refuseReadyTeam", { id });
        await settled();
      });
    }
  };
  return { bring, busy: doing !== null, doing, error, open, team, turnDown };
};

const What = ({ team }: { team: ReadyTeam | undefined }): ReactNode => {
  if (team === undefined) {
    return (
      <p className="muted" role="status">
        {L("ui.readyTeam.opening")}
      </p>
    );
  }
  return team.preview === undefined ? (
    <p className="note">{team.refused}</p>
  ) : (
    <Entering preview={team.preview} />
  );
};

// What the main button says and does, by what waits.
const mainOf = ({
  bring,
  doing,
  error,
  open,
  team,
  turnDown,
}: ReturnType<typeof useReadyTeam>): {
  act: () => Promise<void>;
  label: string;
  ready: boolean;
} => {
  if (team === undefined) {
    return {
      act: open,
      label: L(error === null ? "ui.newAgent.continue" : "ui.account.tryAgain"),
      ready: error !== null,
    };
  }
  const { id, preview } = team;
  return preview === undefined
    ? {
        act: async () => {
          await turnDown(id);
        },
        label: L("ui.readyTeam.without"),
        ready: true,
      }
    : {
        act: async () => {
          await bring(id);
        },
        label:
          doing === "bringing"
            ? L("ui.agentTransfer.importing")
            : L("ui.agentTransfer.confirm", { n: preview.agents.length }),
        ready: true,
      };
};

const TurnDown = ({
  busy,
  team,
  turnDown,
}: ReturnType<typeof useReadyTeam>): ReactNode =>
  team?.preview !== undefined && (
    <button
      className="text-btn"
      disabled={busy}
      onClick={() => {
        void turnDown(team.id);
      }}
      type="button"
    >
      {L("ui.readyTeam.no")}
    </button>
  );

// In place of the jobs, while a team waits.
export const TeamStep = ({
  onChoosing,
  onLater,
}: {
  onChoosing: (choosing: boolean) => void;
  onLater: () => void;
}): ReactNode => {
  const waiting = useReadyTeam(async (made) => {
    await settleFirstSetup(made?.agents[0]?.id);
  }, onChoosing);
  const { busy, error, team } = waiting;
  const person = useStore((s) => youPerson(s)?.name ?? "");
  const [first = ""] = person.trim().split(/\s+/u);
  const { act, label, ready } = mainOf(waiting);
  return (
    <Question
      busy={busy}
      error={error}
      lead={L(
        team !== undefined && team.preview === undefined
          ? "ui.readyTeam.cantLead"
          : "ui.readyTeam.lead"
      )}
      next={label}
      onLater={onLater}
      onNext={() => {
        void act();
      }}
      ready={ready}
      skip={L("ui.firstSetup.skip")}
      step={1}
      title={
        first === ""
          ? L("ui.readyTeam.titleNoName")
          : L("ui.readyTeam.title", { person: first })
      }
      wide
    >
      <div className="agent-transfer__body first-setup__team">
        <What team={team} />
        <TurnDown {...waiting} />
      </div>
    </Question>
  );
};

// A file the owner picked in place of a job.
export const FileStep = ({
  onBack,
  picked: { preview, text },
}: {
  onBack: () => void;
  picked: AgentFilePicked;
}): ReactNode => {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One id for this file as it was picked: tried again after an answer that got
  // lost, the server makes nothing twice.
  const clientId = useRef<string>(undefined);
  const bring = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      clientId.current ??= crypto.randomUUID();
      const made = await call("importAgentFile", {
        clientId: clientId.current,
        first: true,
        text,
        whole: true,
      });
      const [first] = made.agents;
      if (made.before !== true) {
        toast(imported(made), undefined, "ok");
      } else if (first !== undefined) {
        toast(L("ui.readyTeam.before", { name: first.name }));
      }
      await settleFirstSetup(first?.id);
    } catch (error_) {
      setError(message(error_));
    }
    setBusy(false);
  };
  return (
    <Question
      busy={busy}
      error={error}
      next={
        busy
          ? L("ui.agentTransfer.importing")
          : L("ui.agentTransfer.confirm", { n: preview.agents.length })
      }
      onLater={onBack}
      onNext={() => {
        void bring();
      }}
      ready
      skip={L("ui.newAgent.back")}
      step={1}
      title={L("ui.agentTransfer.importTitle")}
      wide
    >
      <div className="agent-transfer__body first-setup__team">
        <Entering preview={preview} />
      </div>
    </Question>
  );
};

const ReadyTeamDialog = ({ onClose }: { onClose: () => void }): ReactNode => {
  const shown = useShown();
  const waiting = useReadyTeam(async (made) => {
    if (!shown.current) {
      return;
    }
    onClose();
    const [first] = made?.agents ?? [];
    if (first !== undefined) {
      await openSetupAgent(first.id);
    }
  });
  const { busy, error, team } = waiting;
  const { act, label, ready } = mainOf(waiting);
  return (
    <Modal
      className="agent-editor agent-transfer"
      onClose={onClose}
      title={L("ui.readyTeam.dialog")}
    >
      <div className="agent-transfer__body">
        {team !== undefined && team.preview === undefined && (
          <p>{L("ui.readyTeam.cantLead")}</p>
        )}
        <What team={team} />
      </div>
      <Failure error={error} />
      <footer className="modal__foot">
        <TurnDown {...waiting} />
        <span className="grow" />
        <button
          className="btn btn--primary btn--sm"
          disabled={busy || !ready}
          onClick={(event) => {
            if (!isRepeat(event)) {
              void act();
            }
          }}
          type="button"
        >
          {label}
        </button>
      </footer>
    </Modal>
  );
};

export const ReadyTeamNotice = (): ReactNode => {
  // While there is no agent the setup itself shows the team.
  const waits = useStore(
    (s) =>
      s.readyTeam &&
      (s.firstSetup === null || s.firstSetup.agentId !== undefined)
  );
  const [open, setOpen] = useState(false);
  return (
    <>
      {waits && (
        <aside className="email-banner">
          <div>
            <strong>{L("ui.readyTeam.notice")}</strong>
          </div>
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              setOpen(true);
            }}
            type="button"
          >
            {L("ui.readyTeam.see")}
          </button>
        </aside>
      )}
      {open && (
        <ReadyTeamDialog
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
};
