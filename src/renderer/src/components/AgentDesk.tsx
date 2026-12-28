// An agent's desktop on its page (docs/adr/0021): opened, watched, taken, given
// back and closed. Who may is the server's to say, in one place
// (src/core/postgres/desks.ts): whoever may not hears that there is none, and
// this isn't on their page. Read again on every 'agent_desks' event, and on
// 'agent_computers', since a desktop comes and goes with its runner.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import type { DeskState, DeskStep, DeskView } from "../../../shared/desks";
import { L, locale } from "../../../shared/lang";
import type { Agent } from "../../../shared/types";
import { confirmDialog } from "../confirm";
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

export function useDesk(agentId: string): Desk {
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
  const { found, retry } = useReadAgain(read, `${computers} ${desks} ${role}`);
  const again = useEffectEvent(retry);
  const isMoving =
    found?.state === "opening" ||
    found?.state === "changing" ||
    found?.state === "closing";
  useEffect(() => {
    const timer = isMoving
      ? setInterval(() => {
          again();
        }, AGAIN_MS)
      : undefined;
    return () => {
      clearInterval(timer);
    };
  }, [isMoving]);
  return { onRead: retry, view: found };
}

const namesOf = (names: string[]): string =>
  new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);

function ReturnDialog({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (step: Act) => void;
}): ReactNode {
  const pick = (step: Act) => () => {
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

type Act = "open" | Exclude<DeskStep, "close-anyway">;

const QUESTIONS = {
  clear: {
    body: "ui.desk.clearBody",
    confirm: "ui.desk.clear",
    title: "ui.desk.clearTitle",
  },
  close: {
    body: "ui.desk.closeBody",
    confirm: "ui.desk.closeConfirm",
    title: "ui.desk.closeTitle",
  },
} as const;

// Where it stands, in words.
const sayingOf = (
  view: DeskView | undefined,
  { isMine, who }: { isMine: boolean; who: string }
): string =>
  view === undefined
    ? L("ui.workspaceManager.loading")
    : {
        asks: L("ui.desk.asks"),
        changing:
          who === ""
            ? L("ui.desk.changing")
            : L("ui.desk.changingTo", { name: who }),
        closed: L("ui.desk.closed"),
        closing: L("ui.desk.closing"),
        held: isMine ? L("ui.desk.mine") : L("ui.desk.heldBy", { name: who }),
        hidden: L("ui.desk.hidden"),
        none: L("ui.desk.gone"),
        opening: L("ui.desk.opening"),
        shown: L("ui.desk.live"),
      }[view.state];

// What this person may do with it as it stands.
const ACTS: Record<DeskView["state"], readonly Act[]> = {
  asks: [],
  changing: [],
  closed: ["open"],
  closing: [],
  held: ["return", "close"],
  hidden: ["take", "clear", "close"],
  none: [],
  opening: [],
  shown: ["take", "close"],
};
const actsFor = (view: DeskView | undefined, isMine: boolean): readonly Act[] =>
  view === undefined || (view.state === "held" && !isMine)
    ? []
    : ACTS[view.state];

const labelOf = (what: Act, state: DeskView["state"] | undefined): string => {
  if (what === "take") {
    return L(state === "hidden" ? "ui.desk.takeAndCheck" : "ui.desk.take");
  }
  return {
    clear: L("ui.desk.clear"),
    close: L("ui.desk.close"),
    open: L("ui.desk.open"),
    return: L("ui.desk.return"),
    "return-clean": L("ui.desk.closeAndReturn"),
  }[what];
};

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

export function AgentDesk({
  agent: { id: agentId, name },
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
  const [busy, setBusy] = useState<Act | null>(null);
  const [asks, setAsks] = useState(false);
  const first = useRef<HTMLButtonElement>(null);

  const wasBusy = useRef(false);

  // The button that was pressed gave its place to another.
  useEffect(() => {
    const isDone = wasBusy.current && busy === null;
    wasBusy.current = busy !== null;
    if (isDone && document.activeElement === document.body) {
      first.current?.focus({ preventScroll: true });
    }
  }, [busy]);

  const go = async (what: Act): Promise<void> => {
    setBusy(what);
    try {
      await (what === "open"
        ? callWithTimeout(CHANGE_MS, "openDesk", { agentId })
        : callWithTimeout(CHANGE_MS, "changeDesk", {
            agentId,
            id: open?.id ?? "",
            step: what,
            turn: open?.turn ?? 0,
          }));
    } catch (error) {
      toast(message(error));
    }
    onRead();
    setBusy(null);
  };
  const press = async (what: Act): Promise<void> => {
    if (what === "return") {
      setAsks(true);
      return;
    }
    const words =
      what === "clear" || what === "close" ? QUESTIONS[what] : undefined;
    const isSure =
      words === undefined ||
      (await confirmDialog({
        body: L(words.body),
        confirm: L(words.confirm),
        danger: true,
        title: L(words.title),
      }));
    if (isSure) {
      await go(what);
    }
  };

  const state = view?.state;
  const keys = L(mac ? "ui.desk.leaveKeysMac" : "ui.desk.leaveKeys");
  const isSeen = open !== undefined && (isMine || open.state === "shown");
  return (
    <div className="desk-view">
      <Card lead={L("ui.desk.lead", { name })} title={L("ui.desk.title")}>
        <div className="desk-view__bar">
          <p className="grow" role="status">
            {sayingOf(view, { isMine, who })}
          </p>
          {actsFor(view, isMine).map((what, n) => (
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
        {state !== "none" && (
          <p className="muted small">{L("ui.desk.files")}</p>
        )}
        {state !== "none" && (
          <p className="muted small">{L("ui.desk.history")}</p>
        )}
      </Card>
      {asks && isMine && (
        <ReturnDialog
          onClose={() => {
            setAsks(false);
          }}
          onPick={(step) => {
            void go(step);
          }}
        />
      )}
    </div>
  );
}
