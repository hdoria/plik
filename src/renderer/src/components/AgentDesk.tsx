// An agent's desktop on its page (docs/adr/0021): opened, watched, taken, given
// back and closed. Who may is the server's to say, in one place
// (src/core/postgres/desks.ts): whoever may not hears that there is none, and
// this isn't on their page. Read again on every 'agent_desks' event, and on
// 'agent_computers', since a desktop comes and goes with its runner, and when
// its agent is archived or comes back.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { BEGIN_EMPTY } from "../../../shared/desks";
import type { DeskState, DeskStep, DeskView } from "../../../shared/desks";
import { L, locale } from "../../../shared/lang";
import type { Agent } from "../../../shared/types";
import { confirmDialog } from "../confirm";
import { actsOf, isStill, labelOf, questionOf, standingOf } from "../desk-page";
import type { DeskAct } from "../desk-page";
import { callWithTimeout } from "../rpc";
import { serves } from "../served";
import { personName, toast, useStore, youPerson } from "../store";
import { useReadAgain } from "../use-read-again";
import { DeskScreen } from "./DeskScreen";
import { message } from "./Invite";
import { Modal } from "./Modal";
import { Card } from "./Pages";

import "../agent-desk.css";

const READ_MS = 30_000;
// Passing it on may wait for a program that is saving, and then for the one before.
const CHANGE_MS = 5 * 60_000;
// While it is on its way somewhere, in case the event that says so is lost.
const AGAIN_MS = 5000;

export interface Desk {
  onRead: () => void;
  view: DeskView | undefined;
}

const isMoving = (view: DeskView | undefined): boolean =>
  view?.state === "opening" ||
  view?.state === "changing" ||
  view?.state === "closing";

export function useDesk({
  archived: isArchived,
  id: agentId,
}: Pick<Agent, "archived" | "id">): Desk {
  const computers = useStore((s) => s.computersRev);
  const desks = useStore((s) => s.desksRev);
  const role = useStore((s) => youPerson(s)?.role);
  const read = useCallback(
    async (): Promise<DeskView> =>
      serves("agentDesk")
        ? await callWithTimeout(READ_MS, "agentDesk", { agentId })
        : { state: "none" },
    [agentId]
  );
  const { found, retry } = useReadAgain(
    read,
    `${computers} ${desks} ${role} ${isArchived}`
  );
  const again = useEffectEvent(retry);
  const isOnItsWay = isMoving(found);
  useEffect(() => {
    const timer = isOnItsWay
      ? setInterval(() => {
          again();
        }, AGAIN_MS)
      : undefined;
    return () => {
      clearInterval(timer);
    };
  }, [isOnItsWay]);
  return { onRead: retry, view: found };
}

const namesOf = (names: string[]): string =>
  new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);

function ReturnDialog({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (step: DeskStep) => void;
}): ReactNode {
  const pick = (step: DeskStep) => () => {
    onClose();
    onPick(step);
  };
  return (
    <Modal onClose={onClose} title={L("ui.desk.returnTitle")}>
      <p className="small modal__lead">{L("ui.desk.returnBody")}</p>
      <p className="small modal__lead">{L("ui.desk.returnClean")}</p>
      <footer className="modal__foot desk-return">
        <button
          className="btn btn--sm"
          onClick={pick("return-clean")}
          type="button"
        >
          {L("ui.desk.closeAndReturn")}
        </button>
        <button
          className="btn btn--primary btn--sm"
          onClick={pick("return")}
          type="button"
        >
          {L("ui.desk.returnAsIs")}
        </button>
      </footer>
    </Modal>
  );
}

function Watching({ view }: { view: DeskState }): ReactNode {
  const names = useStore((s) =>
    namesOf(
      view.watching.map((id) =>
        id === s.you ? L("ui.desk.you") : personName(s, id)
      )
    )
  );
  return (
    names !== "" && (
      <p className="muted small">{L("ui.desk.watching", { names })}</p>
    )
  );
}

// What is kept of it, for whoever may erase it: `view` says it to nobody else.
function Files({
  busy,
  onErase,
  view,
}: {
  busy: boolean;
  onErase: () => void;
  view: DeskView | undefined;
}): ReactNode {
  const files = view !== undefined && "files" in view ? view.files : undefined;
  return (
    files !== undefined && (
      <div className="desk-view__bar">
        <p className="small grow">
          {L(files === "kept" ? "ui.desk.keptThere" : "ui.desk.erasing")}
        </p>
        {files === "kept" && (
          <button
            className="btn btn--sm"
            disabled={busy}
            onClick={onErase}
            type="button"
          >
            {L("ui.desk.erase")}
          </button>
        )}
      </div>
    )
  );
}

const sent = async (
  what: DeskAct,
  agentId: string,
  view: DeskView
): Promise<void> => {
  if (what === "erase") {
    await callWithTimeout(CHANGE_MS, "eraseDesk", { agentId });
  } else if (what === "open" || what === "retry") {
    await callWithTimeout(CHANGE_MS, "openDesk", { agentId });
  } else if (what === "begin-empty") {
    const files = BEGIN_EMPTY;
    await callWithTimeout(CHANGE_MS, "openDesk", { agentId, files });
  } else if (what === "use") {
    const files = view.state === "asks" ? (view.kept?.id ?? "") : "";
    await callWithTimeout(CHANGE_MS, "openDesk", { agentId, files });
  } else {
    const { id, turn } = "id" in view ? view : { id: "", turn: 0 };
    const step = { agentId, id, step: what, turn };
    await callWithTimeout(CHANGE_MS, "changeDesk", step);
  }
};

export function AgentDesk({
  agent: { archived: isArchived, id: agentId, name },
  desk: { onRead, view },
}: {
  agent: Agent;
  desk: Desk;
}): ReactNode {
  const you = useStore((s) => s.you);
  const mac = useStore((s) => s.platform === "mac");
  const open = view !== undefined && "id" in view ? view : undefined;
  const holder = open?.personId;
  const isMine = open?.state === "held" && holder === you;
  const who = useStore((s) =>
    holder === undefined ? "" : personName(s, holder)
  );
  const [busy, setBusy] = useState<DeskAct | null>(null);
  const [asks, setAsks] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  const words = useRef<HTMLParagraphElement>(null);
  // As it was last read, for what was asked before that.
  const latest = useRef(view);
  useEffect(() => {
    latest.current = view;
  }, [view]);

  const wasBusy = useRef(false);
  const follows = useRef<{ since: DeskView | undefined }>(undefined);

  // The button that was pressed gave its place to another, or to none. The next
  // one may only be there once the desktop is read again and has settled.
  useEffect(() => {
    if (wasBusy.current && busy === null) {
      follows.current = { since: view };
    }
    wasBusy.current = busy !== null;
    if (follows.current === undefined || busy !== null) {
      return;
    }
    const { activeElement: at, body } = document;
    const isOn = at === first.current;
    if (!isOn && at !== body && at !== words.current) {
      follows.current = undefined;
      return;
    }
    if (!isOn) {
      (first.current ?? words.current)?.focus({ preventScroll: true });
    }
    if (view !== follows.current.since && !isMoving(view)) {
      follows.current = undefined;
    }
  }, [busy, view]);

  const go = async (what: DeskAct, asked: DeskView): Promise<void> => {
    setBusy(what);
    try {
      await sent(what, agentId, asked);
    } catch (error) {
      toast(message(error));
    }
    onRead();
    setBusy(null);
  };
  const press = async (what: DeskAct): Promise<void> => {
    if (view === undefined) {
      return;
    }
    if (what === "return") {
      setAsks(true);
      return;
    }
    const question = questionOf(what, view, name);
    if (question !== undefined) {
      if (!(await confirmDialog({ ...question, danger: true }))) {
        return;
      }
      if (!isStill(view, latest.current)) {
        toast(L("ui.desk.changedMeanwhile"));
        return;
      }
    }
    await go(what, view);
  };

  const state = view?.state;
  const keys = L(mac ? "ui.desk.leaveKeysMac" : "ui.desk.leaveKeys");
  const isSeen = open !== undefined && (isMine || open.state === "shown");
  return (
    <div className="desk-view">
      <Card lead={L("ui.desk.lead", { name })} title={L("ui.desk.title")}>
        <div className="desk-view__bar">
          <p className="grow" ref={words} role="status" tabIndex={-1}>
            {standingOf(view, { isArchived, isMine, who })}
          </p>
          {actsOf(view, isMine).map((what, n) => (
            <button
              className={`btn btn--sm ${n === 0 ? "btn--primary" : ""}`.trim()}
              disabled={busy !== null}
              key={what}
              onClick={() => {
                void press(what);
              }}
              ref={n === 0 ? first : undefined}
              type="button"
            >
              {labelOf(what, state)}
            </button>
          ))}
        </div>
        {open?.unkept === true && (
          <p className="small" role="alert">
            {L("ui.desk.unkept")}
          </p>
        )}
        {isSeen && (
          <DeskScreen
            isMine={isMine}
            key={`${open.id} ${open.turn}`}
            mac={mac}
            name={name}
            onLeave={() => {
              first.current?.focus();
            }}
            onOver={onRead}
            turn={{ agentId, id: open.id, turn: open.turn }}
          />
        )}
        {open?.state === "shown" && <Watching view={open} />}
        {isMine && (
          <p className="muted small">{L("ui.desk.mineHint", { keys })}</p>
        )}
        <Files
          busy={busy !== null}
          onErase={() => {
            void press("erase");
          }}
          view={view}
        />
        {state !== "none" && (
          <>
            <p className="muted small">{L("ui.desk.files")}</p>
            <p className="muted small">{L("ui.desk.history")}</p>
          </>
        )}
      </Card>
      {asks && isMine && (
        <ReturnDialog
          onClose={() => {
            setAsks(false);
          }}
          onPick={(step) => {
            void go(step, open);
          }}
        />
      )}
    </div>
  );
}
