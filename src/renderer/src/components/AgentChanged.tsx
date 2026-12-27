// What someone else made of a field this person is changing on an agent's page
// (agent-edits.ts), beside what is still to save: they choose between the two.
// Nothing here says who it was, which this page isn't told.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";

import { aiChoice } from "../../../shared/ai-providers";
import { AGENT_EFFORTS } from "../../../shared/effort";
import { L } from "../../../shared/lang";
import type { Agent } from "../../../shared/types";
import { refusalFound } from "../agent-edits";
import type { AgentField, ChangedField } from "../agent-edits";
import { effortName } from "./AgentEffort";
import { modelName } from "./AiModelSelect";
import { AgentAvatar } from "./ui";

// A click aimed at what was there before the page showed this goes over nothing,
// neither theirs nor what was typed. The second of a double click is one: with a
// row gone, the one above it is under the pointer.
const READ_MS = 500;

// What each field is called, as an id of the catalogs.
export const FIELD_NAMES: Record<AgentField, string> = {
  ai: "ui.agentAi.label",
  effort: "ui.agentEffort.label",
  handle: "ui.agentPage.handle",
  instructions: "ui.postgresAgents.instructions",
  look: "ui.pages.appearance",
  name: "ui.pages.name",
  role: "ui.pages.role",
  web: "ui.agentPage.readWeb",
  webSearch: "ui.agentPage.searchWeb",
  wiki: "ui.wiki.wiki",
};

const stampOf = (changed: readonly ChangedField[]): string =>
  JSON.stringify(changed);

// Whether what is shown now was there long enough to be read.
export const useSeen = (changed: readonly ChangedField[]): (() => boolean) => {
  const stamp = stampOf(changed);
  const since = useRef(0);
  // Before it is on the screen, and so before any click on it.
  useLayoutEffect(() => {
    since.current = performance.now();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- it says that something else is shown
  }, [stamp]);
  return () =>
    changed.length === 0 || performance.now() - since.current >= READ_MS;
};

const unlisted = (v: unknown): string | undefined =>
  typeof v === "object" && v !== null && "model" in v
    ? String(v.model)
    : undefined;

const wordsOf = ({ field, now }: ChangedField): string => {
  if (field === "ai") {
    const choice = aiChoice(now);
    // One that left the list goes by the name it came with.
    return choice === undefined
      ? (unlisted(now) ?? L("ui.pages.default"))
      : modelName(choice);
  }
  const effort = AGENT_EFFORTS.find((e) => field === "effort" && e === now);
  if (effort !== undefined) {
    return effortName(effort);
  }
  if (typeof now === "boolean" || field === "wiki") {
    return L(
      now === true || now === "read" ? "ui.pages.on" : "ui.agentPage.off"
    );
  }
  return typeof now === "string" && now !== "" ? now : L("ui.agentPage.blank");
};

export const ChangedMeanwhile = ({
  agent,
  at,
  changed,
  onKeep,
  refused,
  wanted,
}: {
  agent: Agent;
  at: RefObject<HTMLSpanElement | null>;
  changed: readonly ChangedField[];
  onKeep: (field: AgentField) => void;
  // It takes the place of the reason of a refusal, which had the keyboard.
  refused: boolean;
  // They came back for it, from the note on another screen.
  wanted: boolean;
}): ReactNode => {
  useEffect(() => {
    if (wanted) {
      at.current?.focus();
      refusalFound();
    }
  }, [at, wanted]);
  useEffect(() => {
    if (
      refused &&
      (document.activeElement ?? document.body).contains(at.current)
    ) {
      at.current?.focus();
    }
  }, [at, refused]);
  const fields = changed.map(({ field }) => L(FIELD_NAMES[field])).join(", ");
  return (
    <div className="agent-page__changed">
      <span className="field__error" ref={at} role="alert" tabIndex={-1}>
        {/* Said again when what is there changes again. */}
        <span key={stampOf(changed)}>
          {L("ui.agentPage.changedMeanwhile", { fields })}
        </span>
      </span>
      <ul>
        {changed.map((one) => (
          <li key={one.field}>
            <strong>{L(FIELD_NAMES[one.field])}</strong>
            {one.field === "look" ? (
              <AgentAvatar agent={agent} size={32} still />
            ) : (
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- long instructions scroll here, by the keyboard too
              <blockquote tabIndex={0}>{wordsOf(one)}</blockquote>
            )}
            <button
              aria-label={`${L("ui.agentPage.keepTheirs")}: ${L(FIELD_NAMES[one.field])}`}
              className="btn btn--ghost btn--sm"
              onClick={() => {
                onKeep(one.field);
              }}
              type="button"
            >
              {L("ui.agentPage.keepTheirs")}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
