// What agents keep of the conversations this person reads
// (src/core/postgres/agent-memories.ts), on the Memory page and on an agent's
// own. The server says which ones and who may change each. Everyone who reads
// the conversation reads its memories: nothing an agent goes by there is
// hidden from them. A change says which words it goes over: once someone else
// changed those, this person sees the new ones before it is made.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { AGENT_MEMORY_LIMITS } from "../../../shared/agent-memories";
import type { AgentMemoryView } from "../../../shared/agent-memories";
import { L, locale } from "../../../shared/lang";
import { call } from "../rpc";
import { Refused } from "../rpc-errors";
import { serves } from "../served";
import { agentById, navigate, personName, toast, useStore } from "../store";
import { Answered, OneVoice, useAnswer } from "./agent-answer";
import { message } from "./Invite";
import { ago } from "./ui";

import "../postgres-agents.css";

const Where = ({ memory }: { memory: AgentMemoryView }): ReactNode => {
  const channel = useStore((s) =>
    s.conversations.find((c) => c.id === memory.conversationId)
  );
  const agent = useStore((s) => agentById(s, memory.agentId)?.name);
  if (channel === undefined) {
    return null;
  }
  const place =
    channel.kind === "dm"
      ? L("ui.agentMemories.inDm", { agent: agent ?? L("ui.pages.agent") })
      : L("ui.agentMemories.inChannel", { name: channel.name });
  return (
    <button
      className="text-btn"
      onClick={() => {
        navigate({ id: channel.id, kind: "conversation" });
      }}
      type="button"
    >
      {place}
    </button>
  );
};

// Who changed it last, or approved it, and when.
const LastHand = ({ memory }: { memory: AgentMemoryView }): ReactNode => {
  const who = useStore((s) => personName(s, memory.editedBy ?? memory.keptBy));
  const at = memory.editedAt ?? memory.keptAt;
  return (
    <>
      <span>
        {L(
          memory.editedBy === undefined
            ? "ui.agentMemories.keptBy"
            : "ui.agentMemories.editedBy",
          { who }
        )}
      </span>
      <time
        dateTime={new Date(at).toISOString()}
        title={new Date(at).toLocaleString(locale())}
      >
        {ago(at)}
      </time>
    </>
  );
};

const Origin = ({
  memory,
  named,
}: {
  memory: AgentMemoryView;
  named: boolean;
}): ReactNode => {
  const agent = useStore((s) => agentById(s, memory.agentId)?.name);
  return (
    <span className="muted small agent-memory__origin">
      {named && agent !== undefined && <strong>{agent}</strong>}
      <Where memory={memory} />
      <LastHand memory={memory} />
    </span>
  );
};

// A button that had the keyboard's place loses it while a change goes. When the
// change doesn't go through, `T` gets it, unless the person went on elsewhere:
// what is around `T` isn't, and takes the focus of a click on a button in Safari.
const usePlaceBack = <T extends HTMLElement>(
  busy: boolean
): RefObject<T | null> => {
  const place = useRef<T>(null);
  const was = useRef(busy);
  useEffect(() => {
    const at = document.activeElement ?? document.body;
    if (was.current && !busy && at.contains(place.current)) {
      place.current?.focus();
    }
    was.current = busy;
  }, [busy]);
  return place;
};

// A memory open to be changed or deleted, as this person read it: a list read
// again behind it takes nothing from under them.
interface Open {
  // It was changed since, by someone else or in a change of this person's whose
  // answer was lost, and `memory` is how it is now.
  changed: boolean;
  memory: AgentMemoryView;
}

const CHANGED = {
  edit: {
    other: "ui.agentMemories.changedEdit",
    own: "ui.agentMemories.ownEdit",
  },
  remove: {
    other: "ui.agentMemories.changedRemove",
    own: "ui.agentMemories.ownRemove",
  },
} as const;

const Changed = ({
  instead,
  memory,
}: {
  // What this person was doing to it.
  instead: keyof typeof CHANGED;
  memory: AgentMemoryView;
}): ReactNode => {
  const own = useStore((s) => s.you === memory.editedBy);
  return (
    <div className="note note--error agent-memory__changed" role="alert">
      <p>{L(CHANGED[instead][own ? "own" : "other"])}</p>
      <blockquote>{memory.text}</blockquote>
      <span className="small agent-memory__origin">
        <LastHand memory={memory} />
      </span>
    </div>
  );
};

// How it is on the server now. Nothing: it couldn't be read, or isn't there.
const readAgain = async ({
  agentId,
  id,
}: AgentMemoryView): Promise<AgentMemoryView | undefined> => {
  try {
    const { memories } = await call("agentMemories", { agentId });
    return memories.find((m) => m.id === id);
  } catch {
    return undefined;
  }
};

const refusedAs = (error: unknown, code: string): boolean =>
  error instanceof Refused && error.code === code;

const EditMemory = ({
  busy,
  onCancel,
  onSave,
  open: { changed, memory },
}: {
  busy: boolean;
  onCancel: () => void;
  onSave: (text: string) => void;
  open: Open;
}): ReactNode => {
  const [text, setText] = useState(memory.text);
  const field = usePlaceBack<HTMLTextAreaElement>(busy);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() !== "") {
          onSave(text);
        }
      }}
    >
      {changed && <Changed instead="edit" memory={memory} />}
      <textarea
        aria-label={L("ui.agentMemories.words")}
        disabled={busy}
        maxLength={AGENT_MEMORY_LIMITS.text}
        onChange={(e) => {
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) {
            onCancel();
          }
        }}
        ref={field}
        rows={3}
        value={text}
      />
      <span className="agent-memory__actions">
        <button
          className="btn btn--primary btn--sm"
          disabled={busy || text.trim() === ""}
          type="submit"
        >
          {L("ui.memory.save")}
        </button>
        <button
          className="btn btn--sm"
          disabled={busy}
          onClick={() => {
            onCancel();
          }}
          type="button"
        >
          {L("ui.memory.cancel")}
        </button>
      </span>
    </form>
  );
};

const Actions = ({
  asking,
  busy,
  onAsk,
  onEdit,
  onRemove,
}: {
  // Whether it should go for good.
  asking: boolean;
  busy: boolean;
  onAsk: (asking: boolean) => void;
  onEdit: () => void;
  onRemove: () => void;
}): ReactNode => {
  // Not the button that deletes: what the memory says now comes before it.
  const cancel = usePlaceBack<HTMLButtonElement>(busy);
  if (asking) {
    return (
      <span className="agent-memory__actions" role="alert">
        <span className="small">{L("ui.agentMemories.removeSure")}</span>
        <button
          className="btn btn--sm"
          disabled={busy}
          onClick={() => {
            onRemove();
          }}
          type="button"
        >
          {L("ui.agentMemories.removeNow")}
        </button>
        <button
          className="text-btn"
          disabled={busy}
          onClick={() => {
            onAsk(false);
          }}
          ref={cancel}
          type="button"
        >
          {L("ui.memory.cancel")}
        </button>
      </span>
    );
  }
  return (
    <span className="agent-memory__actions">
      <button
        className="text-btn"
        onClick={() => {
          onEdit();
        }}
        type="button"
      >
        {L("ui.memory.edit")}
      </button>
      <button
        className="text-btn"
        onClick={() => {
          onAsk(true);
        }}
        type="button"
      >
        {L("ui.agentMemories.remove")}
      </button>
    </span>
  );
};

const OneMemory = ({
  memory,
  named,
  onChanged,
}: {
  memory: AgentMemoryView;
  named: boolean;
  onChanged: () => void;
}): ReactNode => {
  const [editing, setEditing] = useState<Open>();
  const [removing, setRemoving] = useState<Open>();
  const [busy, setBusy] = useState(false);
  const { id } = memory;
  const close = (): void => {
    setEditing(undefined);
    setRemoving(undefined);
  };
  const leave = (open: Open | undefined): void => {
    close();
    if (open?.changed === true) {
      onChanged();
    }
  };
  // `show`: how it is now, to whom someone else got ahead of.
  const change = async (
    ask: () => Promise<void>,
    show: (open: Open) => void
  ): Promise<void> => {
    setBusy(true);
    try {
      await ask();
      close();
      onChanged();
    } catch (error) {
      const now = refusedAs(error, "changed")
        ? await readAgain(memory)
        : undefined;
      if (now === undefined) {
        toast(message(error));
      } else {
        show({ changed: true, memory: now });
      }
    }
    setBusy(false);
  };
  const remove = async (was: string): Promise<void> => {
    try {
      await call("removeAgentMemory", { id, was });
    } catch (error) {
      // Someone else deleted it first: what was asked for is so.
      if (!refusedAs(error, "not-found")) {
        throw error;
      }
    }
  };
  if (editing !== undefined) {
    return (
      <li className="agent-memory">
        <EditMemory
          busy={busy}
          onCancel={() => {
            leave(editing);
          }}
          onSave={(text) => {
            void change(async () => {
              await call("editAgentMemory", {
                id,
                text,
                was: editing.memory.text,
              });
            }, setEditing);
          }}
          open={editing}
        />
      </li>
    );
  }
  return (
    <li className="agent-memory">
      {removing?.changed === true ? (
        <Changed instead="remove" memory={removing.memory} />
      ) : (
        <p>{memory.text}</p>
      )}
      {!memory.used && (
        <p className="muted small">
          {L("ui.agentMemories.unused")}
          {memory.canEdit && ` ${L("ui.agentMemories.unusedEdit")}`}
        </p>
      )}
      <Origin memory={memory} named={named} />
      {memory.canEdit && (
        <Actions
          asking={removing !== undefined}
          busy={busy}
          onAsk={(asking) => {
            if (asking) {
              setRemoving({ changed: false, memory });
            } else {
              leave(removing);
            }
          }}
          onEdit={() => {
            setEditing({ changed: false, memory });
          }}
          onRemove={() => {
            void change(async () => {
              await remove((removing?.memory ?? memory).text);
            }, setRemoving);
          }}
        />
      )}
    </li>
  );
};

// Of one agent, or of every one this person sees, after `head`. `hit`: the words searched for, and `none` what stands for
// all of it when no memory has them.
export const AgentMemories = ({
  agentId,
  head,
  hit,
  none,
}: {
  agentId?: string;
  head?: ReactNode;
  hit?: (memory: { text: string }) => boolean;
  none?: ReactNode;
}): ReactNode => {
  const [rev, setRev] = useState(0);
  const read = useCallback(
    async () =>
      await call("agentMemories", agentId === undefined ? {} : { agentId }),
    [agentId]
  );
  const answer = useAnswer(read, rev);
  const { lost, value } = answer;
  const found = value?.memories.filter((m) => hit?.(m) ?? true) ?? [];
  const lacks =
    value !== undefined &&
    lost === 0 &&
    found.length === 0 &&
    none !== undefined;
  return (
    <>
      {!lacks && head}
      <Answered
        answer={answer}
        bare={lacks}
        keeps
        name={L(
          agentId === undefined ? "ui.agentMemories.title" : "ui.memory.memory"
        )}
      >
        {({ more }) => (
          <>
            {lacks && none}
            {!lacks && lost === 0 && found.length === 0 && (
              <p className="muted small">{L("ui.agentMemories.none")}</p>
            )}
            {!lacks && (
              <ul className="agent-memories">
                {found.map((m) => (
                  <OneMemory
                    key={m.id}
                    memory={m}
                    named={agentId === undefined}
                    onChanged={() => {
                      setRev((n) => n + 1);
                    }}
                  />
                ))}
              </ul>
            )}
            {!lacks && more && (
              <p className="muted small">{L("ui.agentMemories.more")}</p>
            )}
          </>
        )}
      </Answered>
    </>
  );
};

// On the Memory page, after what the person wrote for themselves, of which `found` says whether any has the `words`
// searched for. With none here, the section goes, as theirs do; with none anywhere, the page says so once.
export const MemoriesOfAgents = ({
  found,
  hit,
  shown,
  words,
}: {
  found: boolean;
  hit: (memory: { text: string }) => boolean;
  shown: boolean;
  words: string;
}): ReactNode => {
  const nowhere = !found && words !== "" && (
    <p className="read-empty">
      {L("ui.memory.noMemoryWith")} “{words}”.
    </p>
  );
  if (!shown || !serves("agentMemories")) {
    return nowhere;
  }
  return (
    <OneVoice>
      <section className="read-group">
        <AgentMemories
          head={
            <h2>
              {L("ui.agentMemories.title")}
              <span>{L("ui.agentMemories.lead")}</span>
            </h2>
          }
          hit={hit}
          {...(words === "" ? {} : { none: nowhere })}
        />
      </section>
    </OneVoice>
  );
};
