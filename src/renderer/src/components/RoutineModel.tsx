// The model a routine runs with, in its window, and what a run used, in its
// history (docs/postgres-routines.md, "A model of its own"). Only the model:
// the account or key is the agent's, and the list has no other.
import { useId } from "react";
import type { ReactNode } from "react";

import { modelsOf, nameOfModel } from "../../../shared/ai-providers";
import type { AiChoice, AiOptions } from "../../../shared/ai-providers";
import { L } from "../../../shared/lang";
import type { Agent, RunModels } from "../../../shared/types";
import { isGone } from "./AiModelSelect";
import { useAiOptions } from "./use-ai-options";

interface Shown {
  // The agent's model now, when there is one.
  inherits?: string;
  models: { id: string; name: string }[];
  // Why it doesn't run as it is.
  warning?: string;
}

// Why nothing the agent answers through would run this routine, whichever the
// model. The routine runs for whoever saves it.
function blocked(
  route: AiChoice,
  options: AiOptions,
  agent: string
): string | undefined {
  if (isGone(route, options)) {
    return L("ui.routineModel.notConnected", { agent });
  }
  const account = options.accounts.find((a) => a.id === route.account);
  if (account === undefined) {
    return undefined;
  }
  const { answers, mine, name, state } = account;
  if (answers === "nobody" || (answers !== "everyone" && !mine)) {
    return L("ui.routineModel.private", { account: name, agent });
  }
  return state === "signed-out"
    ? L("ui.routineModel.signedOut", { account: name, agent })
    : undefined;
}

// What the window shows for this agent, with this model chosen.
export function shownModels(
  agent: Pick<Agent, "ai" | "name">,
  value: string | null,
  options: AiOptions
): Shown {
  const route = agent.ai ?? options.default;
  const models = route === null ? [] : modelsOf(route);
  const gone = value !== null && !models.some((m) => m.id === value);
  const warning =
    (route === null ? undefined : blocked(route, options, agent.name)) ??
    (gone
      ? L("ui.routineModel.gone", {
          agent: agent.name,
          model: nameOfModel(value),
        })
      : undefined);
  return {
    models: models.map(({ id, name }) => ({ id, name })),
    ...(route === null ? {} : { inherits: nameOfModel(route.model) }),
    ...(warning === undefined ? {} : { warning }),
  };
}

const inheritWords = (model: string | undefined): string =>
  model === undefined
    ? L("ui.routineModel.inherit")
    : L("ui.routineModel.inheritNamed", { model });

function ModelSelect({
  disabled,
  hint,
  onChange,
  shown: { inherits, models },
  value,
  warns,
  words,
}: {
  disabled: boolean;
  hint: string;
  onChange: (model: string | null) => void;
  shown: Shown;
  value: string | null;
  warns: boolean;
  words: string | undefined;
}): ReactNode {
  return (
    <label className="field">
      <span className="field__label">{L("ui.agentAi.label")}</span>
      <select
        aria-describedby={hint}
        className="truncate"
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value === "" ? null : e.target.value);
        }}
        value={value ?? ""}
      >
        <option value="">{inheritWords(inherits)}</option>
        {value !== null && !models.some((m) => m.id === value) && (
          <optgroup label={L("ui.routineModel.goneGroup")}>
            <option value={value}>{nameOfModel(value)}</option>
          </optgroup>
        )}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <span className={warns ? "hint hint--warn" : "hint"} id={hint}>
        {words}
      </span>
    </label>
  );
}

// Words with no field of their own, as far from the next one as a field is.
const Loose = ({ words }: { words: string }): ReactNode => (
  <div className="field">
    <p className="hint">{words}</p>
  </div>
);

// `value`: null follows the agent. Whoever doesn't manage agents sees no list,
// as in the agent's page: they may only go back to it.
function ManagedModel(p: {
  agent: Agent;
  disabled: boolean;
  onChange: (model: string | null) => void;
  value: string | null;
}): ReactNode {
  const { agent, value } = p;
  const hint = useId();
  const { failed, options } = useAiOptions();
  if (options === null) {
    return failed ? <Loose words={L("ui.routineModel.failed")} /> : null;
  }
  const shown = shownModels(agent, value, options);
  // Nothing answers here yet, and nothing was chosen.
  if (shown.models.length === 0 && value === null) {
    return null;
  }
  const calm = value === null ? undefined : L("ui.routineModel.own");
  return (
    <ModelSelect
      {...p}
      hint={hint}
      shown={shown}
      warns={shown.warning !== undefined}
      words={shown.warning ?? calm}
    />
  );
}

export function RoutineModelField({
  manages,
  ...p
}: {
  agent: Agent;
  disabled: boolean;
  manages: boolean;
  onChange: (model: string | null) => void;
  value: string | null;
}): ReactNode {
  const hint = useId();
  if (manages) {
    return <ManagedModel {...p} />;
  }
  return p.value === null ? (
    <Loose words={L("ui.routineModel.managers")} />
  ) : (
    <ModelSelect
      {...p}
      hint={hint}
      shown={{ models: [{ id: p.value, name: nameOfModel(p.value) }] }}
      warns
      words={L("ui.routineModel.notYours")}
    />
  );
}

// What a run that ended used, whatever the routine is set to now.
export function runModelWords({ models, unknown }: RunModels): string {
  if (models.length > 0) {
    return L("ui.routineModel.used", {
      // The same one through another provider is said once.
      models: [...new Set(models.map(nameOfModel))].join(", "),
    });
  }
  return unknown === true
    ? L("ui.routineModel.unknown")
    : L("ui.routineModel.none");
}

export const RunModelNote = ({
  className,
  ran,
}: {
  className: string;
  ran: RunModels | undefined;
}): ReactNode =>
  ran === undefined ? null : <p className={className}>{runModelWords(ran)}</p>;
