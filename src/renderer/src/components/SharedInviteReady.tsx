// The window with the link for several people, when it was just made
// (docs/adr/0020-link-de-convite-geral.md). Apart from the page that makes it,
// which may close or be drawn again: the link is shown only this once.
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { SHARED_INVITE_MOST } from "../../../shared/shared-invite";
import { openDialog, toast, useStore } from "../store";
import { Modal } from "./Modal";
import { Icon } from "./ui";

function ReadyDialog({
  link,
  onClose,
}: {
  link: string;
  onClose: () => void;
}): ReactNode {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      field.current?.select();
      toast(L("ui.invite.iCouldntCopySelectTheLink"));
    }
  };
  return (
    <Modal
      title={L("ui.sharedInvite.ready")}
      onClose={onClose}
      className="invite-dialog"
    >
      <p>{L("ui.sharedInvite.readyText", { most: SHARED_INVITE_MOST })}</p>
      <label className="field">
        <span className="field__label">{L("ui.sharedInvite.many")}</span>
        <input
          ref={field}
          readOnly
          value={link}
          onFocus={(event) => {
            event.target.select();
          }}
        />
        <span className="hint">{L("ui.sharedInvite.warning")}</span>
      </label>
      <footer className="modal__foot">
        <span className="grow" />
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={onClose}
        >
          {L("ui.invite.done")}
        </button>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          autoFocus
          onClick={() => {
            void copy();
          }}
        >
          <Icon name={copied ? "check" : "copy"} size={14} />{" "}
          {copied ? L("ui.invite.copied") : L("ui.sharedInvite.copy")}
        </button>
      </footer>
    </Modal>
  );
}

export function SharedInviteReady(): ReactNode {
  const link = useStore((s) =>
    s.dialog?.kind === "shared-invite-ready" ? s.dialog.link : null
  );
  return link === null ? null : (
    <ReadyDialog
      link={link}
      onClose={() => {
        openDialog(null);
      }}
    />
  );
}
