// Where agents run code (docs/agent-computers.md), in People and roles, for the
// owner and administrators: the runners connected to this server and the agents
// that may use one. Read again on every 'agent_computers' event.
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { COMPUTER_LIMITS } from "../../../shared/computers";
import type { ComputersView, RunnerView } from "../../../shared/computers";
import { L, locale } from "../../../shared/lang";
import { ownClick } from "../repeat-click";
import { call, callWithTimeout } from "../rpc";
import { toast, useStore } from "../store";
import { useCopy } from "../use-copy";
import { LoadFailed } from "./AccessOrigins";
import { confirmDialog } from "./Dialogs";
import { message } from "./Invite";
import { Modal } from "./Modal";
import { Card, Toggle } from "./Pages";
import { Icon } from "./ui";

import "../people-roles.css";

// Its files may wait for a desktop there to be over, one after the other.
const REMOVE_MS = 5 * 60_000;

const whose = (
  words: "ui.computers.holds" | "ui.computers.leaving",
  names: readonly string[] | undefined
): string[] => {
  const list = new Intl.ListFormat(locale(), { type: "conjunction" });
  return names === undefined ? [] : [L(words, { names: list.format(names) })];
};

const failed = (e: unknown): void => {
  toast(message(e));
};

function standing(r: RunnerView): {
  hint?: string;
  label: string;
  tone: string;
} {
  if (!r.connected) {
    return {
      hint: L("ui.computers.offHint"),
      label: L("ui.computers.off"),
      tone: "tag tag--warn",
    };
  }
  const offline = r.offline === true;
  const hints = [
    ...(offline ? [L("ui.computers.offlineHint")] : []),
    ...(r.refused > 0 ? [L("ui.computers.refusedHint", { n: r.refused })] : []),
    ...(r.silent > 0 ? [L("ui.computers.silentHint", { n: r.silent })] : []),
  ];
  const isolated = r.ready > 0 || r.refused === 0;
  const connected = L(offline ? "ui.computers.offline" : "ui.computers.on");
  return {
    ...(hints.length > 0 ? { hint: hints.join(" ") } : {}),
    label: isolated ? connected : L("ui.computers.refused"),
    tone: r.ready > 0 && !offline ? "tag tag--ok" : "tag tag--warn",
  };
}

// For one that has files of the agents' desktops: whose, and what becomes of
// them. They can only be erased from here while it is connected.
function RemoveDialog({
  onClose,
  onPick,
  runner: { connected, holds, leaving, name },
}: {
  onClose: () => void;
  onPick: (erase: boolean) => void;
  runner: RunnerView;
}): ReactNode {
  const pick = (erase: boolean) => () => {
    onClose();
    onPick(erase);
  };
  const said = [
    L("ui.computers.removeBody"),
    ...whose(
      "ui.computers.holds",
      holds?.map((one) => one.name)
    ),
    ...whose("ui.computers.leaving", leaving),
    L(connected ? "ui.computers.holdsOn" : "ui.computers.holdsOff"),
  ];
  return (
    <Modal onClose={onClose} title={L("ui.computers.removeTitle", { name })}>
      {said.map((words) => (
        <p className="small modal__lead" key={words}>
          {words}
        </p>
      ))}
      <footer className="modal__foot computers__remove">
        <button
          autoFocus
          className="btn btn--ghost btn--sm"
          onClick={onClose}
          type="button"
        >
          {L("ui.dialogs.cancel")}
        </button>
        <button
          className="btn btn--sm"
          onClick={ownClick(pick(false))}
          type="button"
        >
          {L("ui.computers.removeOnly")}
        </button>
        {connected && (
          <button
            className="btn btn--danger btn--sm"
            onClick={ownClick(pick(true))}
            type="button"
          >
            {L("ui.computers.removeAndErase")}
          </button>
        )}
      </footer>
    </Modal>
  );
}

function Row({ runner: r }: { runner: RunnerView }): ReactNode {
  const [busy, setBusy] = useState<"remove" | "test" | null>(null);
  // As it was when its removal was asked for.
  const [leaves, setLeaves] = useState<RunnerView>();
  const reading = useRef(false);
  const { hint, label, tone } = standing(r);
  const test = async (): Promise<void> => {
    setBusy("test");
    try {
      await call("checkRunner", { id: r.id });
      toast(L("ui.computers.tested", { name: r.name }), undefined, "ok");
    } catch (error) {
      failed(error);
    }
    setBusy(null);
  };
  const remove = async (erase?: string[]): Promise<boolean> => {
    setBusy("remove");
    let done = true;
    try {
      await callWithTimeout(REMOVE_MS, "removeRunner", {
        id: r.id,
        ...(erase === undefined ? {} : { erase }),
      });
    } catch (error) {
      failed(error);
      done = false;
    }
    setBusy(null);
    return done;
  };
  // A desktop that closed since this list was read has files there now.
  const readNow = async (): Promise<RunnerView | undefined> => {
    try {
      const { runners } = await call("agentComputers");
      return runners.find(({ id }) => id === r.id);
    } catch (error) {
      failed(error);
      return undefined;
    }
  };
  // Only the files of whom the list said: the server refuses when there is
  // somebody else, and the list is shown again with them.
  const eraseAndRemove = async (asked: RunnerView): Promise<void> => {
    const agreed = (asked.holds ?? []).map(({ id }) => id);
    if (await remove(agreed)) {
      return;
    }
    const now = await readNow();
    if (now?.holds?.some(({ id }) => !agreed.includes(id)) === true) {
      setLeaves(now);
    }
  };
  const askToRemove = async (): Promise<void> => {
    if (reading.current) {
      return;
    }
    reading.current = true;
    const now = await readNow();
    reading.current = false;
    if (now === undefined) {
      return;
    }
    if (now.holds !== undefined || now.leaving !== undefined) {
      setLeaves(now);
      return;
    }
    const sure = await confirmDialog({
      body: L("ui.computers.removeBody"),
      confirm: L("ui.computers.remove"),
      danger: true,
      title: L("ui.computers.removeTitle", { name: r.name }),
    });
    if (sure) {
      await remove();
    }
  };
  return (
    <div className="table__row people-roles__role-row" data-runner={r.id}>
      <div className="person-row__who grow">
        <strong>{r.name}</strong>
        {r.connected && (
          <span className="muted small">
            {L("ui.computers.ready", { n: r.ready })}
          </span>
        )}
        {hint !== undefined && <span className="small">{hint}</span>}
      </div>
      <div className="people-roles__actions">
        <span className={tone}>{label}</span>
        <button
          className="btn btn--sm"
          disabled={busy !== null || !r.connected}
          onClick={() => {
            void test();
          }}
          type="button"
        >
          {busy === "test" ? L("ui.computers.testing") : L("ui.computers.test")}
          <span className="sr-only"> {r.name}</span>
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={busy !== null}
          onClick={() => {
            void askToRemove();
          }}
          type="button"
        >
          {L("ui.computers.remove")}
          <span className="sr-only"> {r.name}</span>
        </button>
      </div>
      {leaves !== undefined && (
        <RemoveDialog
          onClose={() => {
            setLeaves(undefined);
          }}
          onPick={(erase) => {
            void (erase ? eraseAndRemove(leaves) : remove());
          }}
          runner={leaves}
        />
      )}
    </div>
  );
}

// The server keeps only what proves the key, so it is shown this once.
function NewKey({
  lines,
  network,
  onClose,
  reaches,
}: {
  lines: string;
  network: boolean;
  onClose: () => void;
  reaches: boolean;
}): ReactNode {
  const [copied, copy] = useCopy(lines);
  return (
    <>
      <p className="small modal__lead">{L("ui.computers.keyLead")}</p>
      <textarea
        aria-label={L("ui.computers.keyLines")}
        autoFocus
        className="mono computers__key"
        onFocus={(e) => {
          e.target.select();
        }}
        readOnly
        rows={network ? 4 : 3}
        spellCheck={false}
        value={lines}
      />
      {!reaches && (
        <p className="small modal__lead">{L("ui.computers.keyAddress")}</p>
      )}
      {network && (
        <p className="small modal__lead">{L("ui.computers.keyNetwork")}</p>
      )}
      <p className="small modal__lead">{L("ui.computers.keyOnce")}</p>
      <footer className="modal__foot">
        <button className="btn btn--sm" onClick={copy} type="button">
          <Icon name={copied ? "check" : "copy"} size={14} />{" "}
          <span aria-live="polite">
            {copied ? L("ui.harnessKeys.copied") : L("ui.harnessKeys.copy")}
          </span>
        </button>
        <span className="grow" />
        <button
          className="btn btn--primary btn--sm"
          onClick={onClose}
          type="button"
        >
          {L("ui.computers.done")}
        </button>
      </footer>
    </>
  );
}

function ConnectDialog({
  onClose,
  view: { network, reaches, server },
}: {
  onClose: () => void;
  view: ComputersView;
}): ReactNode {
  const hint = useId();
  const [name, setName] = useState("");
  const [key, setKey] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const able = !busy && name.trim() !== "";
  const create = async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    try {
      const added = await call("addRunner", { name: name.trim() });
      setKey(added.key);
    } catch (error) {
      setSaid(message(error));
    }
    setBusy(false);
  };
  if (key !== null) {
    return (
      <Modal
        onClose={onClose}
        title={L("ui.computers.keyTitle", { name: name.trim() })}
      >
        <NewKey
          lines={[
            `POPOS_SERVER_URL=${server}`,
            `POPOS_RUNNER_KEY=${key}`,
            // Left for whoever installs it, who knows the machine.
            ...(network === true ? ["POPOS_REFUSED_ADDRESSES="] : []),
          ].join("\n")}
          network={network === true}
          onClose={onClose}
          reaches={reaches}
        />
      </Modal>
    );
  }
  return (
    <Modal onClose={onClose} title={L("ui.computers.connect")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (able) {
            void create();
          }
        }}
      >
        <label className="field">
          <span className="field__label">{L("ui.computers.name")}</span>
          <input
            aria-describedby={hint}
            autoFocus
            disabled={busy}
            maxLength={COMPUTER_LIMITS.name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            value={name}
          />
          <span className="hint" id={hint}>
            {L("ui.computers.nameHint")}
          </span>
        </label>
        {said !== null && (
          <p className="field__error" role="alert">
            {said}
          </p>
        )}
        <footer className="modal__foot">
          <span className="grow" />
          <button
            className="btn btn--ghost btn--sm"
            onClick={onClose}
            type="button"
          >
            {L("ui.dialogs.cancel")}
          </button>
          <button
            className="btn btn--primary btn--sm"
            disabled={!able}
            type="submit"
          >
            {L("ui.computers.create")}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function Access({ allowed }: { allowed: readonly string[] }): ReactNode {
  const agents = useStore((s) => s.agents);
  const [saving, setSaving] = useState<string | null>(null);
  const active = agents.filter((a) => !a.archived);
  const pick = async (agentId: string, on: boolean): Promise<void> => {
    setSaving(agentId);
    try {
      await call("setComputerAccess", { agentId, allowed: on });
    } catch (error) {
      failed(error);
    }
    setSaving(null);
  };
  return (
    <section className="connection__part computers__access">
      <h3>{L("ui.computers.access")}</h3>
      <p className="muted small">{L("ui.computers.accessHint")}</p>
      {active.length === 0 && (
        <p className="muted small">{L("ui.connections.noAgents")}</p>
      )}
      <div className="table">
        {active.map((a) => (
          <div className="table__row" data-agent={a.id} key={a.id}>
            <span className="grow truncate">{a.name}</span>
            <Toggle
              disabled={saving === a.id}
              label={a.name}
              on={allowed.includes(a.id)}
              onChange={(on) => {
                void pick(a.id, on);
              }}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

export function AgentComputersCard(): ReactNode {
  const rev = useStore((s) => s.computersRev);
  const [view, setView] = useState<ComputersView | null>(null);
  const [lost, setLost] = useState(0);
  const [tries, setTries] = useState(0);
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const found = await call("agentComputers");
        if (live) {
          setView(found);
          setLost(0);
        }
      } catch {
        if (live) {
          setLost((n) => n + 1);
        }
      }
    };
    void read();
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each one says the list is old
  }, [rev, tries]);
  return (
    <Card
      action={
        view === null ? undefined : (
          <button
            className="btn btn--sm"
            onClick={() => {
              setConnecting(true);
            }}
            type="button"
          >
            <Icon name="plus" size={14} /> {L("ui.computers.connect")}
          </button>
        )
      }
      lead={L(
        view?.network === true
          ? "ui.computers.leadNetwork"
          : "ui.computers.lead"
      )}
      title={L("ui.computers.title")}
    >
      <LoadFailed
        lost={lost}
        name={L("ui.computers.title")}
        retry={() => {
          setTries((n) => n + 1);
        }}
      />
      {view === null && lost === 0 && (
        <p className="muted small" role="status">
          {L("ui.account.loading")}
        </p>
      )}
      {view?.runners.length === 0 && (
        <p className="muted small">{L("ui.computers.empty")}</p>
      )}
      {view !== null && view.runners.length > 0 && (
        <div className="table">
          {view.runners.map((r) => (
            <Row key={r.id} runner={r} />
          ))}
        </div>
      )}
      {/* What an agent was given stays without any computer, for the next one. */}
      {view !== null && view.runners.length + view.agents.length > 0 && (
        <Access allowed={view.agents} />
      )}
      {view !== null && connecting && (
        <ConnectDialog
          onClose={() => {
            setConnecting(false);
          }}
          view={view}
        />
      )}
    </Card>
  );
}
