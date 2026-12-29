// Before something is removed that leaves what agents' desktops keep: what goes
// with it, and whether to erase that too. The way out has the focus.
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { ownClick } from "../repeat-click";
import { Modal } from "./Modal";

import "../people-roles.css";

export function EraseTooDialog({
  erase,
  keep,
  onClose,
  onPick,
  said,
  title,
}: {
  // Without it, nothing can be erased from here.
  erase?: string | undefined;
  keep: string;
  onClose: () => void;
  onPick: (isErasing: boolean) => void;
  said: readonly string[];
  title: string;
}): ReactNode {
  const pick = (isErasing: boolean) => () => {
    onClose();
    onPick(isErasing);
  };
  return (
    <Modal onClose={onClose} title={title}>
      {said.map((words) => (
        <p className="small modal__lead" key={words}>
          {words}
        </p>
      ))}
      <footer className="modal__foot computers__remove">
        <button
          autoFocus
          className="btn btn--ghost btn--sm"
          onClick={onClose}
          type="button"
        >
          {L("ui.dialogs.cancel")}
        </button>
        <button
          className="btn btn--sm"
          onClick={ownClick(pick(false))}
          type="button"
        >
          {keep}
        </button>
        {erase !== undefined && (
          <button
            className="btn btn--danger btn--sm"
            onClick={ownClick(pick(true))}
            type="button"
          >
            {erase}
          </button>
        )}
      </footer>
    </Modal>
  );
}
