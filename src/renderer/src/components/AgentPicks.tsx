// The channels, the skills and the connected services on an agent's page
// (PostgresAgentPage.tsx): what it has, then what it could have, each with a
// switch or a level for whoever may change it on that thing's own screen
// (agent-picks.ts). It waits for the page's Save, as the other fields do.
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { lastFollowerError } from "../../../shared/types";
import type { Agent } from "../../../shared/types";
import { editAgent } from "../agent-edits";
import type { AgentEdits } from "../agent-edits";
import { asPicks, channelRows, serviceRows, skillRows } from "../agent-picks";
import type { PickRow, ServiceRow } from "../agent-picks";
import { navigate, useStore } from "../store";
import { useLeaving } from "./agent-answer";
import { LEVEL, LevelSelect } from "./ConnectionDialog";
import { confirmDialog } from "./Dialogs";
import { Toggle } from "./Pages";
import { Icon } from "./ui";

export interface AgentPickRows {
  channels: PickRow[];
  // Undefined until this page heard what is connected.
  services?: ServiceRow[] | undefined;
  skills: PickRow[];
}

// `heard`: whether what is connected came since the page opened.
export const usePickRows = (agent: Agent, heard: boolean): AgentPickRows => {
  const agents = useStore((s) => s.agents);
  const conversations = useStore((s) => s.conversations);
  const people = useStore((s) => s.people);
  const services = useStore((s) => (heard ? s.services : null));
  const skills = useStore((s) => s.skills);
  const you = useStore((s) => s.you);
  return {
    channels: channelRows({ agents, conversations, people, you }, agent),
    services: serviceRows({ people, services, you }, agent),
    skills: skillRows({ agents, people, skills, you }, agent),
  };
};

const Named = ({ name, note }: { name: string; note?: string }): ReactNode => (
  <>
    <span className="grow">{name}</span>
    {note !== undefined && <span className="muted small">{note}</span>}
  </>
);

// A row that only leads to its screen.
export const OpenRow = ({
  name,
  note,
  onOpen,
}: {
  name: string;
  note?: string | undefined;
  onOpen: () => void;
}): ReactNode => (
  <button
    className="table__row table__row--btn"
    onClick={() => {
      onOpen();
    }}
    type="button"
  >
    <Named name={name} {...(note === undefined ? {} : { note })} />
    <Icon name="chevron" size={12} />
  </button>
);

const noteOf = (agent: Agent, row: PickRow): string | undefined => {
  if (row.everyone) {
    return L("ui.docs.docAccess.allAgents");
  }
  return row.last && row.may
    ? L("ui.agentPage.onlyIt", { name: agent.name })
    : undefined;
};

// Without its last agent a skill would go to all of them, so it stays, and this
// says where to choose another agent or put the skill away.
const explainLast = async (agent: Agent, row: PickRow): Promise<void> => {
  const go = await confirmDialog({
    body: lastFollowerError(agent.name, row.name),
    confirm: L("ui.agentPage.open", { place: "Skills" }),
    title: L("ui.agentPage.onlyIt", { name: agent.name }),
  });
  if (go) {
    navigate({ id: row.id, kind: "skills" });
  }
};

const Row = ({
  agent,
  edits,
  onOpen,
  row,
}: {
  agent: Agent;
  edits: AgentEdits;
  onOpen: () => void;
  row: PickRow;
}): ReactNode => {
  const id = useId();
  const note = noteOf(agent, row);
  const on = edits[row.key] ?? row.on;
  const leaves = row.answersAlone && !on;
  if (!row.may) {
    return <OpenRow name={row.name} note={note} onOpen={onOpen} />;
  }
  return (
    <div className="table__row agent-page__pick" data-pick={row.key}>
      <button
        className="agent-page__pick-name"
        onClick={() => {
          onOpen();
        }}
        type="button"
      >
        <Named name={row.name} {...(note === undefined ? {} : { note })} />
      </button>
      <Toggle
        label={row.name}
        on={on}
        onChange={(next) => {
          if (row.last && !next) {
            void explainLast(agent, row);
          } else {
            editAgent(agent, asPicks([[row.key, next]]));
          }
        }}
        {...(leaves ? { describedBy: id } : {})}
      />
      {/* There before its words, for a screen reader to hear them come. */}
      {row.answersAlone && (
        <p className="agent-page__pick-warning small" id={id} role="status">
          {leaves && L("ui.agentPage.nobodyAnswers", { channel: row.name })}
        </p>
      )}
    </div>
  );
};

// A row someone else moved or took away while it had the keyboard: the focus
// goes on at the same row, or at the list's first control.
const useKeptFocus = () => {
  const box = useRef<HTMLDivElement>(null);
  const held = useRef<string>(undefined);
  // After every render, which is when a row can go.
  useEffect(() => {
    if (
      held.current === undefined ||
      box.current === null ||
      document.activeElement !== document.body
    ) {
      return;
    }
    const again = [
      ...box.current.querySelectorAll<HTMLElement>("[data-pick]"),
    ].find((row) => row.dataset.pick === held.current);
    const next =
      again?.querySelector<HTMLElement>('[role="switch"]') ??
      box.current.querySelector<HTMLElement>("button");
    next?.focus();
  });
  // Whoever went on somewhere else isn't brought back by a list that returns.
  useEffect(() => {
    const elsewhere = (event: Event): void => {
      if (
        !(event.target instanceof Node) ||
        box.current?.contains(event.target) !== true
      ) {
        held.current = undefined;
      }
    };
    document.addEventListener("focusin", elsewhere);
    return () => {
      document.removeEventListener("focusin", elsewhere);
    };
  }, []);
  return {
    box,
    enter: (target: Element): void => {
      held.current = target.closest<HTMLElement>("[data-pick]")?.dataset.pick;
    },
    leave: (): void => {
      held.current = undefined;
    },
  };
};

export const PickList = ({
  agent,
  edits,
  empty,
  hint,
  more,
  onOpen,
  rows,
}: {
  agent: Agent;
  edits: AgentEdits;
  empty: string;
  hint: string;
  more: string;
  onOpen: (id: string) => void;
  rows: PickRow[];
}): ReactNode => {
  const id = useId();
  const focus = useKeptFocus();
  const has = rows.filter((row) => row.on);
  const others = rows.filter((row) => !row.on);
  // What was picked before leaving the tab is in sight again.
  const [open, setOpen] = useState(() =>
    others.some((row) => edits[row.key] === true)
  );
  const listed = (some: PickRow[]): ReactNode => (
    <div className="table">
      {some.map((row) => (
        <Row
          agent={agent}
          edits={edits}
          key={row.key}
          onOpen={() => {
            onOpen(row.id);
          }}
          row={row}
        />
      ))}
    </div>
  );
  return (
    <div
      onBlur={() => {
        focus.leave();
      }}
      onFocus={(event) => {
        focus.enter(event.target);
      }}
      ref={focus.box}
    >
      {has.length === 0 ? <p className="muted small">{empty}</p> : listed(has)}
      {others.length > 0 && (
        <button
          aria-controls={id}
          aria-expanded={open}
          className="text-btn agent-page__others"
          onClick={() => {
            setOpen(!open);
          }}
          type="button"
        >
          <Icon name="chevron" size={12} /> {more}
        </button>
      )}
      {open && others.length > 0 && (
        <div id={id}>
          <p className="muted small">{hint}</p>
          {listed(others)}
        </div>
      )}
    </div>
  );
};

const Service = ({
  agent,
  edits,
  onOpen,
  row,
}: {
  agent: Agent;
  edits: AgentEdits;
  onOpen: () => void;
  row: ServiceRow;
}): ReactNode => {
  const id = useId();
  // Someone may disconnect it while it has the keyboard.
  const leaving = useLeaving();
  const now = LEVEL[row.on]();
  const stopped = row.stopped ? [L("ui.agentPage.stopped")] : [];
  if (!row.may) {
    return (
      <OpenRow
        name={row.name}
        note={[now, ...stopped].join(" · ")}
        onOpen={onOpen}
      />
    );
  }
  const level = edits[row.key] ?? row.on;
  // What it may do until the save, also when someone else sets it meanwhile.
  const kept =
    level === row.on ? [] : [L("ui.agentPage.levelNow", { level: now })];
  const note = [...kept, ...stopped].join(" · ");
  return (
    <div className="table__row agent-page__pick" ref={leaving}>
      <button
        className="agent-page__pick-name"
        onClick={() => {
          onOpen();
        }}
        type="button"
      >
        <span className="grow">{row.name}</span>
        {note !== "" && (
          <span className="muted small" id={id}>
            {note}
          </span>
        )}
      </button>
      <LevelSelect
        aria-describedby={note === "" ? undefined : id}
        aria-label={row.name}
        onPick={(picked) => {
          editAgent(agent, asPicks([[row.key, picked]]));
        }}
        value={level}
      />
    </div>
  );
};

// All that is connected, in one order: a level picked moves no row.
export const ServiceList = ({
  agent,
  edits,
  onOpen,
  rows,
}: {
  agent: Agent;
  edits: AgentEdits;
  onOpen: () => void;
  rows: ServiceRow[];
}): ReactNode =>
  rows.length === 0 ? (
    <p className="muted small">
      {L(agent.archived ? "ui.agentPage.noServices" : "ui.connections.empty")}
    </p>
  ) : (
    <div className="table">
      {rows.map((row) => (
        <Service
          agent={agent}
          edits={edits}
          key={row.key}
          onOpen={onOpen}
          row={row}
        />
      ))}
    </div>
  );
