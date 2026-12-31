// The installation's order is an explicit choice. Show the destination and
// the account for every step before a change can reach the server.
import { useState } from "react";
import type { ReactNode } from "react";

import {
  AI_CATALOG,
  MAX_AI_FALLBACKS,
  sameChoice,
} from "../../../shared/ai-providers";
import type { AiChoice, AiSettings } from "../../../shared/ai-providers";
import { L } from "../../../shared/lang";
import { call } from "../rpc";
import { toast } from "../store";
import { AiModelSelect, isGone, modelName } from "./AiModelSelect";
import { message } from "./Invite";
import { Icon } from "./ui";

function failed(error: unknown): void {
  toast(message(error));
}

function destination(choice: AiChoice, settings: AiSettings): string {
  const provider = AI_CATALOG[choice.provider].name;
  if (choice.account !== undefined) {
    const account = settings.accounts.find((a) => a.id === choice.account);
    return account === undefined
      ? L("ui.aiFallbacks.missing", { provider })
      : L("ui.aiFallbacks.subscription", {
          name: account.name,
          owner: account.owner,
          provider,
        });
  }
  const key = settings.connections.find((c) => c.provider === choice.provider);
  if (key === undefined) {
    return L("ui.aiFallbacks.missing", { provider });
  }
  const last4 = key.last4 ?? "";
  return choice.provider === "openrouter"
    ? L("ui.aiFallbacks.router", { last4 })
    : L("ui.aiFallbacks.key", { last4, provider });
}

function FallbackOrder({ settings }: { settings: AiSettings }): ReactNode {
  const [choices, setChoices] = useState(settings.fallbacks ?? []);
  const [busy, setBusy] = useState(false);
  const saved = settings.fallbacks ?? [];
  const changed =
    choices.length !== saved.length ||
    choices.some((c, i) => !sameChoice(c, saved[i]));
  const available = {
    accounts: settings.accounts.filter(
      (a) => a.state === "ready" && a.answers === "everyone"
    ),
    providers: settings.connections
      .filter(
        (c) =>
          c.state === "ready" && c.source === "settings" && c.id !== undefined
      )
      .map((c) => c.provider),
  };
  const canAdd = available.accounts.length + available.providers.length > 0;
  if (!canAdd && saved.length === 0) {
    return null;
  }
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      const order = choices.map((choice) => {
        if (choice.account !== undefined) {
          return choice;
        }
        const key = settings.connections.find(
          (c) => c.provider === choice.provider
        );
        return { ...choice, connection: key?.id };
      });
      await call("setAiFallbacks", { choices: order });
    } catch (error) {
      failed(error);
    }
    setBusy(false);
  };
  return (
    <section className="ai-providers__part ai-providers__default ai-fallbacks">
      <h3>{L("ui.aiFallbacks.title")}</h3>
      <p className="muted small">{L("ui.aiFallbacks.hint")}</p>
      {!changed && saved.length === 0 && (
        <span className="tag">{L("ui.aiFallbacks.off")}</span>
      )}
      {choices.length > 0 && (
        <ol>
          {choices.map((choice, index) => {
            const model = modelName(choice);
            const move = L("ui.aiFallbacks.move", { model });
            const remove = L("ui.aiFallbacks.remove", { model });
            return (
              <li key={JSON.stringify(choice)}>
                <div className="row">
                  <div className="grow">
                    <strong>{model}</strong>
                    <div className="muted small">
                      {destination(choice, settings)}
                    </div>
                    {isGone(choice, available) && (
                      <span className="field__error">
                        {L("ui.aiFallbacks.unavailable")}
                      </span>
                    )}
                  </div>
                  {index > 0 && (
                    <button
                      aria-label={move}
                      className="icon-btn"
                      disabled={busy}
                      onClick={() => {
                        const next = [...choices];
                        next.splice(index, 1);
                        next.splice(index - 1, 0, choice);
                        setChoices(next);
                      }}
                      title={move}
                      type="button"
                    >
                      <Icon name="up" />
                    </button>
                  )}
                  <button
                    aria-label={remove}
                    className="icon-btn"
                    disabled={busy}
                    onClick={() => {
                      setChoices(choices.toSpliced(index, 1));
                    }}
                    title={remove}
                    type="button"
                  >
                    <Icon name="trash" />
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {canAdd && choices.length < MAX_AI_FALLBACKS && (
        <label className="field">
          <span className="field__label">{L("ui.aiFallbacks.add")}</span>
          <AiModelSelect
            {...available}
            disabled={busy}
            none={undefined}
            onChange={(next) => {
              if (next !== null) {
                if (choices.some((c) => sameChoice(c, next))) {
                  toast(L("ui.aiFallbacks.duplicate"));
                  return;
                }
                setChoices([...choices, next]);
              }
            }}
            value={null}
          />
        </label>
      )}
      {changed && (
        <div className="row">
          <button
            className="btn btn--primary btn--sm"
            disabled={busy || choices.some((c) => isGone(c, available))}
            onClick={() => {
              save().catch(failed);
            }}
            type="button"
          >
            {choices.length > 0
              ? L("ui.aiFallbacks.save")
              : L("ui.aiFallbacks.disable")}
          </button>
          <button
            className="btn btn--sm"
            disabled={busy}
            onClick={() => {
              setChoices(saved);
            }}
            type="button"
          >
            {L("ui.pages.cancel")}
          </button>
        </div>
      )}
    </section>
  );
}

export function AiFallbacks({
  settings,
}: {
  settings: AiSettings | null;
}): ReactNode {
  return settings === null ? null : (
    <FallbackOrder
      key={JSON.stringify([
        settings.fallbacks,
        settings.connections.map((connection) => connection.id),
      ])}
      settings={settings}
    />
  );
}
