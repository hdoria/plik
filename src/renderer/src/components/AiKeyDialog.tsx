// A provider's key, typed here and never shown again (AiProviders.tsx): for a
// provider still to connect, from "Adicionar conta" (AiAccountDialog.tsx), or
// in place of the key one has.
import { useEffect, useEffectEvent, useId, useState } from "react";
import type { ReactNode, SyntheticEvent } from "react";

import { AI_CATALOG } from "../../../shared/ai-providers";
import type { AiSettings, KeyProvider } from "../../../shared/ai-providers";
import { L } from "../../../shared/lang";
import { readAgain } from "../read-again";
import { call } from "../rpc";
import { NoAnswer } from "../rpc-errors";
import { toast, useStore } from "../store";
import { message } from "./Invite";
import { Modal } from "./Modal";
import { Icon } from "./ui";

const failed = (e: unknown): void => {
  toast(message(e));
};

export const keyTitle = (fixed: KeyProvider | undefined): string =>
  fixed === undefined
    ? L("ui.aiProviders.connectTitle")
    : L("ui.aiProviders.replaceTitle", { provider: AI_CATALOG[fixed].name });

// A key sent with no answer back: the server may have it or not.
interface Unanswered {
  // When the key there before it had last been checked.
  before: number | undefined;
  last4: string;
  provider: KeyProvider;
  words: string;
}

// Some providers end every key alike, so the last characters alone don't tell a
// new key from the one it replaced.
const isThere = (now: AiSettings, sent: Unanswered): boolean =>
  now.connections.some(
    (c) =>
      c.provider === sent.provider &&
      c.last4 === sent.last4 &&
      c.checkedAt !== sent.before
  );

// `onBack`: to where the kind of account was chosen. `checkedAt`: of the key
// the provider has now.
export function KeyForm({
  checkedAt,
  onBack,
  onClose,
  provider: fixed,
  providers,
}: {
  checkedAt?: number | undefined;
  onBack?: () => void;
  onClose: () => void;
  provider: KeyProvider | undefined;
  providers: readonly KeyProvider[];
}): ReactNode {
  const [picked, setPicked] = useState(fixed ?? providers[0]);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unanswered, setUnanswered] = useState<Unanswered>();
  const rev = useStore((s) => s.aiRev);
  const hint = useId();
  const say = (words: string): void => {
    setError(words);
    setBusy(false);
  };
  // `now`: what the server has, or undefined when that didn't come either.
  const tell = useEffectEvent(
    (sent: Unanswered, now: AiSettings | undefined): void => {
      if (now !== undefined && isThere(now, sent)) {
        onClose();
      } else {
        say(sent.words);
      }
    }
  );
  // Only what the server has tells, so it is read before anything is said. It
  // may still be asking the provider by then: the news of a change reads again.
  useEffect(
    () =>
      unanswered === undefined
        ? undefined
        : readAgain(
            async () => await call("aiSettings"),
            (now) => {
              tell(unanswered, now);
            },
            (again, before) => {
              // The first one lost is not worth a word: the next is on its way.
              if (before > 0 || !again) {
                tell(unanswered, undefined);
              }
            }
          ),
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the news say that what was read is old
    [rev, unanswered]
  );
  // Another key, or another try, is not the one that was lost.
  const forget = (): void => {
    setError(null);
    setUnanswered(undefined);
  };
  const save = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (picked === undefined || key.trim() === "" || busy) {
      return;
    }
    setBusy(true);
    forget();
    const typed = key.trim();
    try {
      await call("connectAiProvider", { key: typed, provider: picked });
      onClose();
    } catch (error_) {
      const words = message(error_);
      if (error_ instanceof NoAnswer) {
        const last4 = typed.slice(-4);
        setUnanswered({ before: checkedAt, last4, provider: picked, words });
      } else {
        say(words);
      }
    }
  };
  return (
    <form
      onSubmit={(e) => {
        save(e).catch(failed);
      }}
    >
      {fixed === undefined && (
        <label className="field">
          <span className="field__label">{L("ui.aiProviders.provider")}</span>
          <select
            disabled={busy}
            onChange={(e) => {
              setPicked(providers.find((p) => p === e.target.value));
              forget();
            }}
            value={picked}
          >
            {providers.map((p) => (
              <option key={p} value={p}>
                {AI_CATALOG[p].name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span className="field__label">{L("ui.aiProviders.key")}</span>
        <input
          aria-describedby={hint}
          autoComplete="off"
          autoFocus
          disabled={busy}
          onChange={(e) => {
            setKey(e.target.value);
            forget();
          }}
          spellCheck={false}
          type="password"
          value={key}
        />
        <span className="hint" id={hint}>
          {L("ui.aiProviders.keyHint")}
        </span>
      </label>
      {error !== null && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <footer className="modal__foot row--wrap">
        {onBack !== undefined && (
          <button
            className="btn btn--ghost btn--sm"
            disabled={busy}
            onClick={onBack}
            type="button"
          >
            <Icon name="back" size={14} /> {L("ui.connections.back")}
          </button>
        )}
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
          disabled={busy || key.trim() === ""}
          type="submit"
        >
          {busy ? L("ui.aiProviders.checking") : L("ui.aiProviders.save")}
        </button>
      </footer>
    </form>
  );
}

// Another key for a provider that has one.
export const KeyDialog = ({
  checkedAt,
  onClose,
  provider,
}: {
  checkedAt: number | undefined;
  onClose: () => void;
  provider: KeyProvider;
}): ReactNode => (
  <Modal onClose={onClose} title={keyTitle(provider)}>
    <KeyForm
      checkedAt={checkedAt}
      onClose={onClose}
      provider={provider}
      providers={[provider]}
    />
  </Modal>
);
