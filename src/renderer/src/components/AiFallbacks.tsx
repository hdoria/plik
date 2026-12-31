// The installation's order is an explicit choice. Show the destination and
// the account for every step before a change can reach the server.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  AI_CATALOG,
  MAX_AI_FALLBACKS,
  sameChoice,
} from "../../../shared/ai-providers";
import type {
  AiChoice,
  AiFallback,
  AiSettings,
} from "../../../shared/ai-providers";
import { L } from "../../../shared/lang";
import { callWithTimeout } from "../rpc";
import { Refused, RpcRejection } from "../rpc-errors";
import { serves } from "../served";
import {
  getState,
  openingRevision,
  reportAdmin,
  toast,
  useStore,
} from "../store";
import { AiModelSelect, isGone, modelName } from "./AiModelSelect";
import { message } from "./Invite";
import { Icon } from "./ui";

type OnSaved = (confirmed?: AiSettings | null) => void;
type Current = () => boolean;

function withSource(choice: AiChoice, settings: AiSettings): AiFallback {
  if (choice.account !== undefined) {
    return choice;
  }
  const id = settings.connections.find(
    (c) => c.provider === choice.provider
  )?.id;
  return id === undefined ? choice : { ...choice, connection: id };
}

function hasOrder(settings: AiSettings, sent: readonly AiFallback[]): boolean {
  const saved = settings.fallbacks ?? [];
  return (
    saved.length === sent.length &&
    saved.every(
      (choice, at) =>
        sameChoice(choice, sent[at]) &&
        withSource(choice, settings).connection === sent[at]?.connection
    )
  );
}

function useSaveOrder(
  settings: AiSettings,
  onSaved: OnSaved,
  resetDraft: () => void
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<AiFallback[] | null>(null);
  const [previous, setPrevious] = useState(settings);
  const saving = useRef(false);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  if (settings !== previous) {
    setPrevious(settings);
    if (pending !== null && hasOrder(settings, pending)) {
      setPending(null);
      setError(null);
    }
  }
  const verify = async (
    sent: AiFallback[],
    current: Current
  ): Promise<void> => {
    const revision = getState().aiRev;
    let now: AiSettings;
    try {
      now = await callWithTimeout(15_000, "aiSettings");
    } catch (error_) {
      if (!current()) {
        return;
      }
      if (error_ instanceof Refused && error_.code === "not-allowed") {
        onSaved(null);
        toast(message(error_));
      } else {
        setPending(sent);
        setError(L("ui.rpc.changeNotConfirmed"));
      }
      return;
    }
    if (!current()) {
      return;
    }
    if (getState().aiRev !== revision) {
      setPending(sent);
      setError(L("ui.rpc.changeNotConfirmed"));
      return;
    }
    setPending(null);
    onSaved(now);
    if (!hasOrder(now, sent)) {
      setError(L("ui.rpc.changeNotConfirmed"));
    }
  };
  const write = async (
    order: AiFallback[],
    current: Current
  ): Promise<void> => {
    try {
      await callWithTimeout(15_000, "setAiFallbacks", { choices: order });
      if (current()) {
        resetDraft();
        onSaved();
      }
    } catch (error_) {
      if (current()) {
        if (error_ instanceof RpcRejection) {
          setError(message(error_));
        } else {
          await verify(order, current);
        }
      }
    }
  };
  const save = (choices: AiChoice[]): void => {
    const { you } = getState();
    const opened = openingRevision();
    const current = (): boolean => {
      const state = getState();
      return (
        live.current &&
        !state.coreDown &&
        state.you === you &&
        openingRevision() === opened &&
        reportAdmin(state) &&
        window.tucano?.isSignedOut?.() !== true
      );
    };
    if (saving.current || !current()) {
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    const finished = (): void => {
      saving.current = false;
      if (live.current) {
        setBusy(false);
      }
    };
    const work =
      pending === null
        ? write(
            choices.map((choice) => withSource(choice, settings)),
            current
          )
        : verify(pending, current);
    void work
      .catch((error_: unknown) => {
        if (current()) {
          setError(message(error_));
        }
      })
      .finally(finished);
  };
  return { busy, error, pending, save };
}

function saveLabel(choices: AiChoice[], pending: AiFallback[] | null): string {
  if (pending === null) {
    return choices.length > 0
      ? L("ui.aiFallbacks.save")
      : L("ui.aiFallbacks.disable");
  }
  return L("ui.aiFallbacks.verify");
}

function sources(settings: AiSettings) {
  return {
    accounts: settings.accounts.filter(
      (account) => account.state === "ready" && account.answers === "everyone"
    ),
    providers: settings.connections
      .filter(
        (connection) =>
          connection.state === "ready" &&
          connection.source === "settings" &&
          connection.id !== undefined
      )
      .map((connection) => connection.provider),
  };
}

function needsDraft(draft: AiFallback[], settings: AiSettings): boolean {
  const available = sources(settings);
  return (
    !hasOrder(settings, draft) &&
    draft.every(
      (choice) =>
        !isGone(choice, available) &&
        withSource(choice, settings).connection === choice.connection
    )
  );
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

function FallbackOrder({
  onSaved,
  settings,
}: {
  onSaved: OnSaved;
  settings: AiSettings;
}): ReactNode {
  const [draft, setDraft] = useState<AiFallback[] | null>(null);
  const [previous, setPrevious] = useState(settings);
  if (settings !== previous) {
    setPrevious(settings);
    if (draft !== null && !needsDraft(draft, settings)) {
      setDraft(null);
    }
  }
  const { busy, error, pending, save } = useSaveOrder(settings, onSaved, () => {
    setDraft(null);
  });
  const saved = settings.fallbacks ?? [];
  const choices = draft ?? saved;
  const changed = draft !== null && !hasOrder(settings, draft);
  const available = sources(settings);
  const setChoices = (next: AiChoice[]): void => {
    setDraft(next.map((choice) => withSource(choice, settings)));
  };
  const canAdd = available.accounts.length + available.providers.length > 0;
  if (!canAdd && saved.length === 0) {
    return null;
  }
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
      {error !== null && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      {(changed || pending !== null) && (
        <div className="row">
          <button
            className="btn btn--primary btn--sm"
            disabled={
              busy ||
              (pending === null && choices.some((c) => isGone(c, available)))
            }
            onClick={() => {
              save(choices);
            }}
            type="button"
          >
            {saveLabel(choices, pending)}
          </button>
          <button
            className="btn btn--sm"
            disabled={busy}
            onClick={() => {
              setDraft(null);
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
  onSaved,
  settings,
}: {
  onSaved: OnSaved;
  settings: AiSettings | null;
}): ReactNode {
  const you = useStore((s) => s.you);
  return settings === null || !serves("setAiFallbacks") ? null : (
    <FallbackOrder key={you} onSaved={onSaved} settings={settings} />
  );
}
