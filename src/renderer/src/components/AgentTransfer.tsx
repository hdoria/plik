// Agents in a file, on PostgreSQL (docs/agent-transfer.md): taken out from an
// agent's page, with what to look at before sharing it, and brought in from the
// new agent's window, which shows all a file would make before it makes any.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { AGENT_FILE, AGENT_FILE_PACKED } from "../../../shared/agent-transfer";
import type {
  AgentFileExport,
  AgentFileFinding,
  AgentFileImport,
  AgentFileLeft,
  AgentFilePreview,
} from "../../../shared/agent-transfer";
import { L } from "../../../shared/lang";
import type { Agent } from "../../../shared/types";
import { useAgentAccess } from "../postgres-agents";
import { isRepeat } from "../repeat-click";
import { call } from "../rpc";
import { serves } from "../served";
import { toast, useStore } from "../store";
import { effortName } from "./AgentEffort";
import { Out } from "./AgentTransferOut";
import { TakeAlong, Team } from "./AgentTransferTeam";
import type { Along } from "./AgentTransferTeam";
import { message } from "./Invite";
import { Modal } from "./Modal";
import { ScrolledText } from "./ScrolledText";
import { AgentAvatar } from "./ui";

import "../postgres-agents.css";

// Whether the window is still open when an answer comes.
export const useShown = (): { current: boolean } => {
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return shown;
};

export const Failure = ({ error }: { error: string | null }): ReactNode =>
  error !== null && (
    <p className="field__error" role="alert">
      {error}
    </p>
  );

// ---------- Out ----------

const save = (text: string, handles: string[]): void => {
  const [only = ""] = handles.length === 1 ? handles : [];
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/json" })
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = only === "" ? "agents.json" : `agent-${only}.json`;
  link.click();
  URL.revokeObjectURL(url);
};

const Choice = ({
  agents,
  along,
  chosen,
  onAlong,
  onChange,
}: {
  agents: Agent[];
  along: Along;
  chosen: ReadonlySet<string>;
  onAlong: (along: Along) => void;
  onChange: (chosen: ReadonlySet<string>) => void;
}): ReactNode => (
  <>
    <p>{L("ui.agentTransfer.exportLead")}</p>
    <fieldset className="agent-transfer__choice">
      <legend className="field__label">{L("ui.agentTransfer.also")}</legend>
      {agents.map((agent) => (
        <label key={agent.id}>
          <input
            checked={chosen.has(agent.id)}
            onChange={(event) => {
              const next = new Set(chosen);
              if (event.target.checked) {
                next.add(agent.id);
              } else {
                next.delete(agent.id);
              }
              onChange(next);
            }}
            type="checkbox"
          />
          <AgentAvatar agent={agent} size={22} />
          <span>{agent.name}</span>
        </label>
      ))}
    </fieldset>
    <TakeAlong along={along} onChange={onAlong} />
    <p className="hint">{L("ui.agentTransfer.goes")}</p>
    <p className="hint">{L("ui.agentTransfer.stays")}</p>
  </>
);

const FOUND: Record<AgentFileFinding["kind"], string> = {
  email: "ui.agentTransfer.found.email",
  link: "ui.agentTransfer.found.link",
  number: "ui.agentTransfer.found.number",
  person: "ui.agentTransfer.found.person",
  secret: "ui.agentTransfer.found.secret",
};

const Findings = ({
  file: { findings, more },
}: {
  file: AgentFileExport;
}): ReactNode =>
  findings.length > 0 && (
    <section className="note">
      <strong>{L("ui.agentTransfer.found")}</strong>
      <ul className="agent-transfer__list">
        {findings.map(({ kind, text, where }) => (
          <li key={`${kind} ${where} ${text}`}>
            {L(FOUND[kind])} · {where}: <code>{text}</code>
          </li>
        ))}
      </ul>
      {more && (
        <p>{L("ui.agentTransfer.foundMore", { most: findings.length })}</p>
      )}
    </section>
  );

// `team`: the routines or the channels were asked for, so it says how many go,
// also when none does.
const Ready = ({
  file,
  team,
}: {
  file: AgentFileExport;
  team: boolean;
}): ReactNode => (
  <>
    <p role="status">
      {L("ui.agentTransfer.ready", {
        agents: file.agents.length,
        skills: file.skills.length,
      })}
      {team &&
        ` ${L("ui.agentTransfer.readyTeam", {
          channels: file.channels?.length ?? 0,
          routines: file.routines?.length ?? 0,
        })}`}
    </p>
    <p>{L(team ? "ui.agentTransfer.rereadTeam" : "ui.agentTransfer.reread")}</p>
    <Findings file={file} />
    <Team team={file} way="out" />
    <details className="agent-transfer__text">
      <summary>{L("ui.agentTransfer.seeFile")}</summary>
      <ScrolledText
        as="pre"
        className="agent-transfer__words"
        label={L("ui.agentTransfer.seeFile")}
        text={file.text}
      />
    </details>
  </>
);

export const ExportDialog = ({
  agent,
  onClose,
}: {
  agent: Agent;
  onClose: () => void;
}): ReactNode => {
  const agents = useStore((s) => s.agents);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set([agent.id])
  );
  const [along, setAlong] = useState<Along>({
    channels: false,
    routines: false,
  });
  const [file, setFile] = useState<AgentFileExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useShown();
  const there = agents.filter((a) => !a.archived && a.deleted !== true);
  const going = there.filter((a) => chosen.has(a.id));

  const prepare = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const made = await call("exportAgents", {
        agentIds: going.map(({ id }) => id),
        ...along,
      });
      if (shown.current) {
        setFile(made);
      }
    } catch (error_) {
      setError(message(error_));
    }
    setBusy(false);
  };

  return (
    <Modal
      className="agent-editor agent-transfer"
      onClose={onClose}
      title={L("ui.agentTransfer.exportTitle")}
    >
      <div className="agent-transfer__body">
        {file === null ? (
          <Choice
            agents={there}
            along={along}
            chosen={chosen}
            onAlong={setAlong}
            onChange={setChosen}
          />
        ) : (
          <Ready file={file} team={along.channels || along.routines} />
        )}
      </div>
      <Failure error={error} />
      <footer className="modal__foot">
        <span className="grow" />
        <button
          className="btn btn--ghost btn--sm"
          onClick={(event) => {
            if (isRepeat(event)) {
              return;
            }
            if (file === null) {
              onClose();
            } else {
              setFile(null);
            }
          }}
          type="button"
        >
          {L(file === null ? "ui.dialogs.cancel" : "ui.newAgent.back")}
        </button>
        {file === null ? (
          <button
            className="btn btn--primary btn--sm"
            disabled={
              busy || going.length === 0 || going.length > AGENT_FILE.agents
            }
            onClick={() => {
              void prepare();
            }}
            type="button"
          >
            {L(
              busy ? "ui.agentTransfer.preparing" : "ui.agentTransfer.prepare"
            )}
          </button>
        ) : (
          <button
            className="btn btn--primary btn--sm"
            onClick={(event) => {
              if (isRepeat(event)) {
                return;
              }
              save(
                file.text,
                going.map(({ handle }) => handle)
              );
              onClose();
            }}
            type="button"
          >
            {L("ui.agentTransfer.download")}
          </button>
        )}
      </footer>
    </Modal>
  );
};

// Whether this person can take this agent out in a file.
export const useMayExport = (agent: Agent): boolean => {
  const manages = useAgentAccess()?.manage === true;
  return manages && !agent.archived && serves("exportAgents");
};

// ---------- In ----------

export interface AgentFilePicked {
  preview: AgentFilePreview;
  text: string;
}

// The package of another app, as a call takes it. The server alone opens it.
const packed = (bytes: Uint8Array): string => {
  let raw = "";
  for (const byte of bytes) {
    raw += String.fromCodePoint(byte);
  }
  return `${AGENT_FILE_PACKED.start}${btoa(raw)}`;
};

// How every .tgz starts, read as text.
const PACKAGE = "\u001F\uFFFD";

// What a file has for the server, or why it is too much for it.
const contents = async (
  file: File
): Promise<{ over: string } | { text: string }> => {
  // A character is one byte at least: this one is too long whatever it says.
  const text = file.size > AGENT_FILE.text * 4 ? null : await file.text();
  // One too big to open says by its name alone that it is a package.
  if (text?.startsWith(PACKAGE) ?? /\.t?gz$/iu.test(file.name)) {
    return file.size > AGENT_FILE_PACKED.bytes
      ? { over: L("shared.agentTransfer.packageTooBig") }
      : { text: packed(new Uint8Array(await file.arrayBuffer())) };
  }
  return text === null || text.length > AGENT_FILE.text
    ? { over: L("shared.agentTransfer.tooLong") }
    : { text };
};

export const PickAgentFile = ({
  onPicked,
}: {
  onPicked: (picked: AgentFilePicked) => void;
}): ReactNode => {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useShown();
  if (!serves("importAgentFile")) {
    return null;
  }
  const read = async (file: File): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const given = await contents(file);
      if ("over" in given) {
        setError(given.over);
      } else {
        const { text } = given;
        // This page shows all of it, so the routines and the channels may come.
        const preview = await call("previewAgentFile", { text, whole: true });
        if (shown.current) {
          onPicked({ preview, text });
        }
      }
    } catch (error_) {
      setError(message(error_));
    }
    setBusy(false);
  };
  return (
    <div className="agent-transfer__pick">
      <input
        accept=".json,.md,.tgz"
        hidden
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          event.target.value = "";
          if (file !== undefined) {
            void read(file);
          }
        }}
        ref={input}
        type="file"
      />
      <button
        className="text-btn"
        disabled={busy}
        onClick={() => {
          input.current?.click();
        }}
        type="button"
      >
        {L(busy ? "ui.agentTransfer.reading" : "ui.agentTransfer.import")}
      </button>
      <Failure error={error} />
    </div>
  );
};

const LEFT: Record<AgentFileLeft, string> = {
  access: "ui.agentTransfer.left.access",
  channels: "ui.agentTransfer.left.channels",
  models: "ui.agentTransfer.left.models",
  routines: "ui.agentTransfer.left.routines",
  skills: "ui.agentTransfer.left.skills",
  structure: "ui.agentTransfer.left.structure",
};

// All that a file would bring in.
export const Entering = ({
  preview,
}: {
  preview: AgentFilePreview;
}): ReactNode => (
  <>
    {preview.from === "openclaw" && (
      <p>
        {L("ui.agentTransfer.fromOpenClaw")}
        {preview.out !== undefined &&
          preview.out.length > 0 &&
          ` ${L("ui.agentTransfer.seeOut")}`}
      </p>
    )}
    <p>{L("ui.agentTransfer.importLead")}</p>
    <p className="hint">{L("ui.agentTransfer.inTest")}</p>
    <ul className="agent-transfer__entering">
      {preview.agents.map((agent) => (
        <li key={agent.handle}>
          <AgentAvatar agent={{ name: agent.name, ...agent.look }} size={32} />
          <div>
            <strong>{agent.name}</strong>{" "}
            <span className="muted small">
              @{agent.handle}
              {agent.role !== "" && ` · ${agent.role}`}
            </span>
            {agent.was !== undefined && (
              <span className="hint">
                {L("ui.agentTransfer.wasAgent", { was: agent.was })}
              </span>
            )}
            <span className="hint">
              {L("ui.agentEffort.label")}: {effortName(agent.effort)}
            </span>
            {agent.skills.length > 0 && (
              <span className="hint">
                {L("ui.agentTransfer.uses", { names: agent.skills.join(", ") })}
              </span>
            )}
            {agent.instructions === "" ? (
              <span className="hint">
                {L("ui.agentTransfer.noInstructions")}
              </span>
            ) : (
              <details className="agent-transfer__text" open>
                <summary>{L("ui.postgresAgents.instructions")}</summary>
                <ScrolledText
                  as="pre"
                  className="agent-transfer__words"
                  label={`${L("ui.postgresAgents.instructions")}: ${agent.name}`}
                  text={agent.instructions}
                />
              </details>
            )}
          </div>
        </li>
      ))}
    </ul>
    {preview.skills.length > 0 && (
      <section>
        <h3 className="field__label">{L("ui.agentTransfer.skills")}</h3>
        {preview.skills.map((skill) => (
          <details className="agent-transfer__text" key={skill.name}>
            <summary>{skill.name}</summary>
            {skill.was !== undefined && (
              <p className="hint">
                {L("ui.agentTransfer.was", { was: skill.was })}
              </p>
            )}
            <p className="small">{skill.description}</p>
            <ScrolledText
              as="pre"
              className="agent-transfer__words"
              label={`${L("ui.agentTransfer.skills")}: ${skill.name}`}
              text={skill.body}
            />
          </details>
        ))}
      </section>
    )}
    <Team team={preview} way="in" />
    <Out out={preview.out} />
    {preview.left.length > 0 && (
      <section className="note">
        <strong>{L("ui.agentTransfer.left")}</strong>
        <ul className="agent-transfer__list">
          {preview.left.map((what) => (
            <li key={what}>{L(LEFT[what])}</li>
          ))}
        </ul>
      </section>
    )}
  </>
);

export const imported = ({
  agents,
  channels = 0,
  routines = 0,
}: AgentFileImport): string =>
  channels + routines === 0
    ? L("ui.agentTransfer.imported", { n: agents.length })
    : L("ui.agentTransfer.importedTeam", {
        channels,
        n: agents.length,
        routines,
      });

export const ImportAgentsDialog = ({
  onBack,
  onClose,
  onMade,
  picked,
}: {
  onBack: () => void;
  onClose: () => void;
  // Not called when the window closed before the answer: the person stays where
  // they are.
  onMade: (made: AgentFileImport["agents"]) => void;
  picked: AgentFilePicked;
}): ReactNode => {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One id for this file as it was picked: tried again after an answer that got
  // lost, the server makes nothing twice.
  const clientId = useRef<string>(undefined);
  const sent = useRef(false);
  const shown = useShown();
  const { preview, text } = picked;

  const bring = async (): Promise<void> => {
    if (sent.current) {
      return;
    }
    sent.current = true;
    setSaving(true);
    setError(null);
    try {
      clientId.current ??= crypto.randomUUID();
      const made = await call("importAgentFile", {
        clientId: clientId.current,
        text,
        whole: true,
      });
      toast(imported(made), undefined, "ok");
      if (shown.current) {
        onMade(made.agents);
      }
    } catch (error_) {
      sent.current = false;
      setSaving(false);
      setError(message(error_));
    }
  };

  return (
    <Modal
      className="agent-editor agent-transfer"
      onClose={onClose}
      title={L("ui.agentTransfer.importTitle")}
    >
      <div className="agent-transfer__body">
        <Entering preview={preview} />
      </div>
      <Failure error={error} />
      <footer className="modal__foot">
        <span className="grow" />
        <button
          className="btn btn--ghost btn--sm"
          disabled={saving}
          onClick={onBack}
          type="button"
        >
          {L("ui.newAgent.back")}
        </button>
        <button
          className="btn btn--primary btn--sm"
          disabled={saving}
          onClick={() => {
            void bring();
          }}
          type="button"
        >
          {saving
            ? L("ui.agentTransfer.importing")
            : L("ui.agentTransfer.confirm", { n: preview.agents.length })}
        </button>
      </footer>
    </Modal>
  );
};
