// The email of whom an invite is for, which a server that sends email asks for
// (docs/adr/0013): its field, and the window that asks it of an invite made
// before the rule when someone wants another link for it.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { RefusalCode } from "../../../shared/administration";
import { L } from "../../../shared/lang";
import { signInEmail } from "../../../shared/sign-in-email";
import { Refused } from "../rpc-errors";
import { message } from "./Invite";
import { Modal } from "./Modal";

const ABOUT_EMAIL: ReadonlySet<string> = new Set<RefusalCode>([
  "email-invalid",
  "email-invited",
  "email-required",
  "email-taken",
]);

// Whether the server's refusal is about the address, to be said beside it.
export const aboutEmail = (error: unknown): boolean =>
  error instanceof Refused && ABOUT_EMAIL.has(error.code);

// What is wrong with an address before the server hears of it. Empty: nothing.
export const emailTrouble = (typed: string): string => {
  if (typed.trim() === "") {
    return L("ui.invite.emailRequired");
  }
  return signInEmail(typed) === undefined ? L("ui.account.invalidEmail") : "";
};

export function InviteEmailField({
  error,
  onChange,
  onEnter,
  value,
}: {
  error: string;
  onChange: (typed: string) => void;
  onEnter: () => void;
  value: string;
}): ReactNode {
  const field = useRef<HTMLInputElement>(null);
  // Whoever is told that the address won't do is taken back to it.
  useEffect(() => {
    if (error !== "") {
      field.current?.focus();
    }
  }, [error]);
  return (
    <div className={`field ${error === "" ? "" : "has-error"}`}>
      <label className="field__label" htmlFor="invite-email">
        {L("ui.invite.email")}
      </label>
      <input
        ref={field}
        id="invite-email"
        type="email"
        autoFocus
        required
        aria-describedby="invite-email-note"
        aria-invalid={error !== ""}
        autoCapitalize="none"
        maxLength={254}
        spellCheck={false}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            onEnter();
          }
        }}
      />
      {error === "" ? (
        <span className="hint" id="invite-email-note">
          {L("ui.invite.emailHint")}
        </span>
      ) : (
        <span className="field__error" id="invite-email-note" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

// `renew`: makes the other link, and answers once it is made.
export function InviteEmailDialog({
  onClose,
  renew,
}: {
  onClose: () => void;
  renew: (email: string) => Promise<void>;
}): ReactNode {
  const [email, setEmail] = useState("");
  // The second of two quick clicks comes before the button is drawn disabled.
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const [error, setError] = useState("");
  const make = async (): Promise<void> => {
    if (sent.current) {
      return;
    }
    const trouble = emailTrouble(email);
    setWrong(trouble);
    setError("");
    if (trouble !== "") {
      return;
    }
    sent.current = true;
    setBusy(true);
    try {
      await renew(email.trim());
    } catch (error_) {
      (aboutEmail(error_) ? setWrong : setError)(message(error_));
      sent.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal title={L("ui.invite.makeAnotherLink")} onClose={onClose}>
      <p className="muted">{L("ui.invite.oldInviteNeedsEmail")}</p>
      <InviteEmailField
        error={wrong}
        value={email}
        onChange={(typed) => {
          setEmail(typed);
          setWrong("");
        }}
        onEnter={() => {
          void make();
        }}
      />
      {error === "" ? null : (
        <p className="note note--error" role="alert">
          {error}
        </p>
      )}
      <footer className="modal__foot">
        <span className="grow" />
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={onClose}
        >
          {L("ui.invite.cancel")}
        </button>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={busy}
          onClick={() => {
            void make();
          }}
        >
          {L("ui.invite.makeAnotherLink")}
        </button>
      </footer>
    </Modal>
  );
}
