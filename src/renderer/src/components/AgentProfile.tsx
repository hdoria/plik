// What an agent's page changes (components/PostgresAgentPage.tsx): who it is,
// at the top, what it does and the model it answers through. Nothing reaches
// the server before the save, which sends only what changed here.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefCallback, RefObject } from "react";

import { AGENT_LIMITS } from "../../../shared/agents";
import {
  instructionLengthNote,
  RECOMMENDED_INSTRUCTION_LENGTH,
} from "../../../shared/instructions";
import { L } from "../../../shared/lang";
import type { Agent } from "../../../shared/types";
import {
  discardEdits,
  dropEdit,
  editAgent,
  editsOf,
  editsRefused,
  editsSaved,
  editsUnanswered,
  editsWhere,
  fieldsOf,
  goOver,
  heardOwn,
  keepRefusal,
  noteClosed,
  noteStopped,
  refusalFound,
  savingEdits,
  unansweredPicks,
  useChangedFields,
  useRefusal,
  useSavingEdits,
  wasOf,
} from "../agent-edits";
import type {
  AgentEdits,
  AgentField,
  AgentFields,
  Refusal,
} from "../agent-edits";
import { isPick, picksOf, sendPicks } from "../agent-picks";
import type { AnyRow, PickKey } from "../agent-picks";
import { usePlaceBack } from "../place-back";
import { opensAgent, readAccess, useAgentAccess } from "../postgres-agents";
import { call } from "../rpc";
import { FailedError, NoAnswer, Refused } from "../rpc-errors";
import { serves } from "../served";
import { agentById, getState, openDialog, toast } from "../store";
import { isPageBehind } from "../window-over";
import { AgentAiField } from "./AgentAi";
import { ChangedMeanwhile, FIELD_NAMES, useSeen } from "./AgentChanged";
import { AgentHero } from "./AgentHero";
import { lookOf } from "./AgentIdentityFields";
import { ReleaseAgent } from "./AgentTest";
import { ExportDialog, useMayExport } from "./AgentTransfer";
import { ContextMenu } from "./Dialogs";
import type { MenuItem, MenuState } from "./Dialogs";
import { message } from "./Invite";
import { ColorPicker, LookPicker } from "./LookPicker";
import { Section } from "./Pages";
import { talkTo } from "./PostgresAgents";
import { Icon } from "./ui";

const LONGEST = {
  handle: 32,
  name: AGENT_LIMITS.name,
  role: AGENT_LIMITS.role,
};

const openArchive = (agentId: string): void => {
  openDialog({ agentId, kind: "agent-archive" });
};

interface Edited {
  agent: Agent;
  edits: AgentEdits;
}

const Look = ({ agent, shown }: { agent: Agent; shown: Agent }): ReactNode => {
  const patch = (change: Partial<Agent>): void => {
    editAgent(agent, { look: lookOf({ ...shown, ...change }) });
  };
  return (
    <>
      <span className="field__label">{L("ui.pages.color")}</span>
      <ColorPicker agent={shown} patch={patch} />
      <span className="field__label">{L("ui.pages.face")}</span>
      <LookPicker agent={shown} patch={patch} pictures={false} />
    </>
  );
};

export const AgentHead = ({ agent, edits }: Edited): ReactNode => {
  const [menu, setMenu] = useState<MenuState>(null);
  const [exporting, setExporting] = useState(false);
  const mayExport = useMayExport(agent);
  const { look, ...fields } = { ...fieldsOf(agent), ...edits };
  const shown: Agent = {
    ...agent,
    handle: fields.handle,
    name: fields.name,
    role: fields.role,
    ...look,
  };
  const talk = (): void => {
    talkTo(agent.id);
  };
  const active = !agent.archived;
  // Archived by someone else with the dialog open: it doesn't come back with the agent.
  if (exporting && !mayExport) {
    setExporting(false);
  }
  const mayArchive = active && serves("archiveAgent");
  const more: MenuItem[] = [
    ...(mayExport
      ? [
          {
            icon: "doc" as const,
            label: L("ui.agentTransfer.export"),
            onClick: () => {
              setExporting(true);
            },
          },
        ]
      : []),
    ...(mayArchive
      ? [
          {
            icon: "archive" as const,
            label: L("ui.pages.archive"),
            onClick: () => {
              openArchive(agent.id);
            },
          },
        ]
      : []),
  ];
  return (
    <>
      <AgentHero
        action={
          active && (
            <>
              <ReleaseAgent agent={agent} />
              <button className="btn btn--primary" onClick={talk} type="button">
                <Icon name="bubble" size={15} /> {L("ui.agentCard.message")}
              </button>
            </>
          )
        }
        agent={shown}
        back={
          active
            ? {
                label: L("ui.pages.chatWithName", { name: agent.name }),
                onClick: talk,
              }
            : undefined
        }
        badge={
          active &&
          agent.testing === true && (
            <span className="tag">{L("ui.agentTest.badge")}</span>
          )
        }
        edits={active}
        handleError={null}
        isNew={false}
        look={<Look agent={agent} shown={shown} />}
        moreOpen={menu !== null}
        onLeave={() => {
          // Nothing is saved before the save button.
        }}
        onMore={
          mayExport || mayArchive
            ? (button) => {
                const at = button.getBoundingClientRect();
                setMenu({
                  from: button,
                  items: more,
                  x: at.right - 230,
                  y: at.bottom + 4,
                });
              }
            : undefined
        }
        onType={(field, value) => {
          const typed: Partial<AgentFields> = {
            [field]: value.slice(0, LONGEST[field]),
          };
          editAgent(agent, typed);
        }}
      />
      {menu !== null && (
        <ContextMenu
          menu={menu}
          onClose={() => {
            setMenu(null);
          }}
        />
      )}
      {exporting && (
        <ExportDialog
          agent={agent}
          onClose={() => {
            setExporting(false);
          }}
        />
      )}
    </>
  );
};

export const ArchivedNote = ({ agent }: { agent: Agent }): ReactNode => (
  <div className="archived-banner">
    <Icon name="archive" size={15} />
    <span className="grow">
      <strong>{L("ui.pages.nameIsArchived", { name: agent.name })}</strong>{" "}
      {L("ui.pages.itDoesntReplyDoesntRunRoutines")}
    </span>
    {serves("archiveAgent") && (
      <button
        className="btn btn--sm btn--primary"
        onClick={() => {
          openArchive(agent.id);
        }}
        type="button"
      >
        {L("ui.sidebar.reactivate")}
      </button>
    )}
  </div>
);

export const AgentProfile = ({ agent, edits }: Edited): ReactNode => {
  const service = useAgentAccess()?.service;
  const { ai, effort, instructions } = { ...fieldsOf(agent), ...edits };
  const { name } = agent;
  return (
    <fieldset className="member-lock" disabled={agent.archived}>
      <div className="agent-sections">
        <Section
          bare
          help={L("ui.postgresAgents.instructionsHint")}
          title={L("ui.pages.whatNameDoes", { hasName: true, name })}
        >
          <textarea
            aria-label={L("ui.postgresAgents.instructions")}
            className="instructions"
            maxLength={AGENT_LIMITS.instructions}
            onChange={(event) => {
              editAgent(agent, { instructions: event.target.value });
            }}
            placeholder={L("ui.postgresAgents.instructionsPlaceholder")}
            rows={3}
            value={instructions}
          />
          <p className="hint">{L("ui.pages.writeItAsYouWouldForANew")}</p>
          {instructions.length > RECOMMENDED_INSTRUCTION_LENGTH && (
            <p className="hint hint--warn">
              {instructionLengthNote(instructions.length)}
            </p>
          )}
        </Section>
        {service === "unavailable" && (
          <p className="hint">{L("ui.postgresAgents.serviceOffEditor")}</p>
        )}
        {serves("aiOptions") && (
          <AgentAiField
            effort={effort}
            onChange={(choice) => {
              editAgent(agent, { ai: choice });
            }}
            onEffort={(value) => {
              editAgent(agent, { effort: value });
            }}
            title={L("ui.agentPage.modelAndEffort")}
            value={ai}
          />
        )}
      </div>{" "}
    </fieldset>
  );
};

// An empty @handle keeps the one it has.
const asked = ({ handle, name, ...rest }: AgentEdits): AgentEdits => ({
  ...rest,
  ...(handle === undefined || handle.trim() === ""
    ? {}
    : { handle: handle.trim() }),
  ...(name === undefined ? {} : { name: name.trim() }),
});

// The agent left them, or managing agents did, and this page may not have heard.
// Not when it asked for the web: whoever still manages agents is refused that,
// which only the owner and admins change.
const closes = (error: unknown, sent: AgentEdits): boolean =>
  error instanceof Refused &&
  (error.code === "not-found" ||
    (error.code === "not-allowed" &&
      sent.web === undefined &&
      sent.webSearch === undefined));

// Nobody said no: the server may have saved it, or some of it.
const isUnsure = (error: unknown): boolean =>
  error instanceof NoAnswer || error instanceof FailedError;

// On its page, or in a note on the screen they went to meanwhile. Without `why`,
// some of it never went.
const refuse = (
  id: string,
  why?: string,
  { closed = false, ...about }: Omit<Refusal, "why"> & { closed?: boolean } = {}
): void => {
  const agent = agentById(getState(), id);
  const opens = opensAgent(readAccess(), agent);
  if (opens && keepRefusal(id, why, about)) {
    return;
  }
  // To the server, an archived agent isn't there to change either.
  if (!opens || (closed && !agent.archived)) {
    noteClosed();
  } else {
    noteStopped(id);
  }
};

// One that was already there when the page opened was said before, by a note or
// by this page: it isn't said again, and gets the focus only from the note.
const Reason = ({
  at,
  heldRef,
  known,
  wanted,
  why,
}: {
  at: RefObject<HTMLSpanElement | null>;
  // Whether this had the keyboard as it went, for what takes its place.
  heldRef: RefObject<boolean>;
  known: boolean;
  wanted: boolean;
  why: string;
}): ReactNode => {
  useEffect(() => {
    if (wanted) {
      at.current?.focus();
      refusalFound();
    }
  }, [at, wanted]);
  useLayoutEffect(() => {
    const shown = at.current;
    return () => {
      heldRef.current = shown !== null && document.activeElement === shown;
    };
  }, [at, heldRef]);
  return (
    <span
      className="field__error grow"
      ref={at}
      role={known ? "status" : "alert"}
      tabIndex={-1}
    >
      {why}
    </span>
  );
};

// The button that let theirs go goes with it, and so may the whole bar.
const Kept = ({ kept }: { kept: { field: AgentField } }): ReactNode => {
  const at = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // At the end of the page and never seen: the page stays where it was.
    at.current?.focus({ preventScroll: true });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each one says it was done again
  }, [kept]);
  return (
    <span className="sr-only" ref={at} role="status" tabIndex={-1}>
      {L("ui.agentPage.keptTheirs", { field: L(FIELD_NAMES[kept.field]) })}
    </span>
  );
};

const isChanged = (error: unknown): boolean =>
  error instanceof Refused && error.code === "changed";

// Again, once, when the page heard meanwhile that what it went over was this
// person's own save, whose answer was lost. `asking` is left as it was last sent.
const sendFields = async (
  id: string,
  asking: NonNullable<Refusal["changed"]>
): Promise<Agent> => {
  const send = async (): Promise<Agent> =>
    await call("updateAgent", { id, ...asking.sent, was: asking.was });
  try {
    return await send();
  } catch (error) {
    const own = isChanged(error) ? heardOwn(id, asking) : undefined;
    if (own === undefined) {
      throw error;
    }
    asking.was = own;
    return await send();
  }
};

// What the bar says with no reason to give. It takes the keyboard from a reason
// that had it and went by itself.
const Unsaved = ({ heldRef }: { heldRef: RefObject<boolean> }): ReactNode => {
  const at = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (heldRef.current) {
      heldRef.current = false;
      at.current?.focus();
    }
  }, [heldRef]);
  return (
    <span className="grow" ref={at} role="status" tabIndex={-1}>
      {L("ui.agentPage.unsaved")}
    </span>
  );
};

// The bar goes with the keyboard in it, which would be back at the start of the
// page: `to` has it instead. `leaves` is for a save, `held` when its button had the
// keyboard: it is off meanwhile, and leaves it on nothing.
const useWayOut = (
  saving: boolean,
  to: RefObject<HTMLElement | null>
): { barRef: RefCallback<HTMLElement>; leaves: (held: boolean) => void } => {
  const heldRef = useRef(false);
  useEffect(() => {
    if (!saving) {
      heldRef.current = false;
    }
  }, [saving]);
  // React calls what this returns just before it takes the bar off the page.
  const barRef = useCallback(
    (bar: HTMLElement) => () => {
      if (!heldRef.current && !bar.contains(document.activeElement)) {
        return;
      }
      // After what came with this, which may have taken it (Kept).
      queueMicrotask(() => {
        const at = document.activeElement ?? document.body;
        if (at.contains(to.current) && !isPageBehind()) {
          to.current?.focus({ preventScroll: true });
        }
      });
    },
    [to]
  );
  const leaves = (held: boolean): void => {
    heldRef.current = held;
  };
  return { barRef, leaves };
};

const saveWords = (saving: boolean, over: boolean): string => {
  if (saving) {
    return L("ui.pages.saving");
  }
  return L(over ? "ui.agentPage.saveOver" : "ui.dialogs.save");
};

// Under every tab, while something here is not saved. `rows`: what a refused
// channel, skill or service is called, unless that didn't come. `openTab`: has the
// keyboard once this goes with it.
export const SaveEdits = ({
  agent,
  edits,
  openTab,
  rows,
}: Edited & {
  openTab: RefObject<HTMLElement | null>;
  rows: AnyRow[];
}): ReactNode => {
  const saving = useSavingEdits(agent.id);
  const { isNews, refusal, wanted } = useRefusal(agent.id);
  const changed = useChangedFields(agent, edits);
  const seen = useSeen(changed);
  const place = usePlaceBack<HTMLSpanElement>(saving);
  const { barRef, leaves } = useWayOut(saving, openTab);
  const heldRef = useRef(false);
  // Only for what came in its place, which took it by now.
  useEffect(() => {
    heldRef.current = false;
  });
  const [kept, setKept] = useState<{ field: AgentField }>();
  // The one that was already here when the page opened, and was said.
  const [found, setFound] = useState(isNews ? undefined : refusal);
  if (found !== undefined && found !== refusal) {
    setFound(undefined);
  }
  const said = (key: PickKey, why: string): string => {
    const row = rows.find((r) => r.key === key);
    return row === undefined ? why : `${row.name}: ${why}`;
  };
  // `held`: whether the button had the keyboard.
  const save = async (held: boolean): Promise<void> => {
    if (edits.name?.trim() === "") {
      refuse(agent.id, L("ui.postgresAgents.nameNeeded"));
      return;
    }
    if (!seen()) {
      return;
    }
    if (changed.length > 0) {
      goOver(agent.id, changed);
    }
    const fields = editsWhere(edits, (field) => !isPick(field));
    const sent = asked(fields);
    const asking = { sent, was: wasOf(agent, sent) };
    leaves(held);
    savingEdits(agent.id, edits);
    let saved: Agent | undefined;
    try {
      if (Object.keys(fields).length > 0) {
        saved = await sendFields(agent.id, asking);
      }
    } catch (error) {
      const ours =
        error instanceof NoAnswer
          ? editsUnanswered(agent, edits)
          : editsRefused(agent, edits, error instanceof FailedError);
      if (ours) {
        refuse(agent.id, message(error), {
          closed: closes(error, edits),
          ...(isChanged(error) ? { changed: asking } : {}),
          ...(isUnsure(error) ? { lost: edits } : {}),
        });
      }
      return;
    }
    const picks = picksOf(edits);
    const { done, failed, lost } = await sendPicks(
      agent.id,
      picks,
      unansweredPicks(agent.id)
    );
    const now = saved ?? agentById(getState(), agent.id) ?? agent;
    const through = { ...fields, ...done };
    const stopped = failed
      .filter(({ error }) => error instanceof FailedError)
      .map(({ key }) => key);
    const ours =
      lost === undefined
        ? editsSaved(now, edits, through, stopped)
        : editsUnanswered(agent, edits, through, lost, stopped);
    if (!ours) {
      return;
    }
    const each = Object.fromEntries(
      failed.map(({ error, key }) => [key, said(key, message(error))])
    );
    const words = Object.values(each);
    if (picks.some(([key]) => !Object.hasOwn(done, key))) {
      refuse(
        agent.id,
        words.length > 0 ? words.join(" ") : undefined,
        failed.some(({ error }) => isUnsure(error)) ? { each, lost: edits } : {}
      );
    } else if (
      // Not while something of it was changed again.
      !Object.keys(edits).some((field) =>
        Object.hasOwn(editsOf(agent.id), field)
      )
    ) {
      toast(L("ui.pages.saved"), undefined, "ok");
    }
  };
  const none = Object.keys(edits).length === 0;
  // A refusal stays to be read when what it refused left the page meanwhile.
  const bar = !none || refusal !== undefined;
  return (
    <>
      {kept !== undefined && <Kept kept={kept} />}
      {bar && (
        <div className="agent-page__save" ref={barRef}>
          {changed.length > 0 && (
            <ChangedMeanwhile
              agent={agent}
              at={place}
              changed={changed}
              onKeep={(field) => {
                if (!seen()) {
                  return;
                }
                dropEdit(agent.id, field);
                setKept({ field });
              }}
              heldRef={heldRef}
              wanted={wanted}
            />
          )}
          <div className="agent-page__save-row">
            {refusal === undefined ||
            (refusal.changed !== undefined && changed.length > 0) ? (
              <Unsaved heldRef={heldRef} />
            ) : (
              <Reason
                at={place}
                heldRef={heldRef}
                known={refusal === found}
                wanted={wanted}
                why={refusal.why}
              />
            )}
            <button
              className="btn btn--ghost btn--sm"
              disabled={saving}
              onClick={() => {
                discardEdits(agent.id);
              }}
              type="button"
            >
              {L("ui.teams.discard")}
            </button>
            <button
              className="btn btn--primary btn--sm"
              disabled={saving || none}
              onClick={({ currentTarget }) => {
                void save(currentTarget === document.activeElement);
              }}
              type="button"
            >
              {saveWords(saving, changed.length > 0)}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
