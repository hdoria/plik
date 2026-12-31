// The month's limit on AI use, in Usage (PostgreSQL, docs/postgres-reports.md):
// how much of it is gone, and the field that sets it or takes it away. The ones
// of an agent and of a person are made of the same parts (AiLimitOf.tsx).
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { isAiLimit, LEAST_ROOM, MAX_AI_LIMIT } from "../../../shared/ai-limit";
import type { MonthlyLimit } from "../../../shared/ai-limit";
import { L } from "../../../shared/lang";
import { call } from "../rpc";
import { toast } from "../store";
import { Place, useLeaving } from "./agent-answer";
import { message } from "./Invite";
import { tokens } from "./ui";

interface Words {
  // What stops once no other call fits.
  reached: string;
  // Whose it is, as a screen reader hears the bar.
  title: string;
}

// How much of a limit is gone, drawn.
export function Bar({
  percent,
  title,
}: {
  percent: number;
  title: string;
}): ReactNode {
  return (
    <span
      aria-label={title}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={percent}
      className="usage-meter"
      role="progressbar"
    >
      <span className="usage-meter__fill" style={{ width: `${percent}%` }} />
    </span>
  );
}

// Never "100%" while there is still some left.
export const percentOf = (used: number, limit: number): number =>
  used >= limit ? 100 : Math.floor((used / limit) * 100);

function Meter({
  limit,
  reached,
  title,
  used,
}: Words & { limit: number; used: number }): ReactNode {
  const full = limit - used < LEAST_ROOM;
  const percent = percentOf(used, limit);
  return (
    <div
      className={full ? "usage-limit__state is-danger" : "usage-limit__state"}
    >
      <Bar percent={percent} title={title} />
      <p className="small">
        {full
          ? reached
          : L("ui.aiLimit.left", { left: tokens(limit - used), percent })}
      </p>
    </div>
  );
}

// How much of it is gone, and how much is left.
export function LimitUse({
  held,
  limit,
  used,
  ...words
}: MonthlyLimit & Words): ReactNode {
  return (
    <>
      <p className="usage-limit__total">
        <strong>{tokens(used)}</strong>{" "}
        <span className="muted small">
          {limit === null
            ? L("ui.aiLimit.usedNoLimit")
            : L("ui.aiLimit.usedOf", { limit: tokens(limit) })}
        </span>
      </p>
      {held > 0 && (
        <p className="muted small usage-limit__held">
          {L("ui.aiLimit.held", { held: tokens(held) })}
        </p>
      )}
      {limit !== null && <Meter limit={limit} used={used} {...words} />}
    </>
  );
}

// Keyed by the limit it starts from: a new one is written in it.
export function LimitForm({
  limit,
  onSave,
}: {
  limit: number | null;
  onSave: (tokens: number | null) => Promise<unknown>;
}): ReactNode {
  const hint = useId();
  // A new limit puts another form in its place, with the focus still in this one.
  const form = useLeaving();
  const [draft, setDraft] = useState(limit === null ? "" : String(limit));
  const [busy, setBusy] = useState(false);
  const asked = draft.trim() === "" ? undefined : Number(draft);
  const next = isAiLimit(asked) ? asked : undefined;
  const able = next !== undefined && next !== limit;
  // The page reads its numbers again on the event every change sends.
  const save = async (value: number | null): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await onSave(value);
    } catch (error) {
      toast(message(error));
    }
    setBusy(false);
  };
  return (
    <form
      className="usage-limit__form"
      onSubmit={(e) => {
        e.preventDefault();
        if (able) {
          void save(next);
        }
      }}
      ref={form}
    >
      <label className="field">
        <span className="field__label">{L("ui.aiLimit.field")}</span>
        <input
          aria-describedby={hint}
          className="input"
          inputMode="numeric"
          max={MAX_AI_LIMIT}
          min={0}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          placeholder={L("ui.usage.noLimit")}
          readOnly={busy}
          step={1}
          type="number"
          value={draft}
        />
        <span className="hint" id={hint}>
          {next === undefined
            ? L("ui.aiLimit.hint")
            : L("ui.aiLimit.preview", { amount: tokens(next) })}
        </span>
      </label>
      <div className="usage-limit__actions">
        {/* While it goes out they can't act, and still hold the keyboard's place. */}
        <button
          aria-disabled={busy || undefined}
          className="btn btn--sm"
          disabled={!able}
          type="submit"
        >
          {L("ui.aiLimit.save")}
        </button>
        {limit !== null && (
          <button
            aria-disabled={busy || undefined}
            className="btn btn--ghost btn--sm"
            onClick={() => {
              void save(null);
            }}
            type="button"
          >
            {L("ui.aiLimit.remove")}
          </button>
        )}
      </div>
    </form>
  );
}

export function AiLimit(all: MonthlyLimit): ReactNode {
  const title = L("ui.aiLimit.title");
  return (
    <section className="read-group usage-card usage-limit">
      <h2>{title}</h2>
      <p className="muted small usage-card__lead">{L("ui.aiLimit.about")}</p>
      <Place className="usage-limit__one" name={title}>
        <LimitUse {...all} reached={L("ui.aiLimit.reached")} title={title} />
        <LimitForm
          key={all.limit ?? "none"}
          limit={all.limit}
          onSave={async (next) => {
            await call("setAiLimit", { tokens: next });
          }}
        />
      </Place>
    </section>
  );
}
