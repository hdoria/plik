// A person's own message after it was sent (docs/postgres-message-edits.md):
// changing and deleting it, and what everyone reads of a message that was
// changed or deleted. PostgreSQL only.
import { useEffect, useId, useRef, useState } from "react";
import type {
  KeyboardEvent,
  ReactNode,
  RefCallback,
  RefObject,
  SubmitEvent,
} from "react";
import { createPortal } from "react-dom";

import { L, locale } from "../../../shared/lang";
import type { Message } from "../../../shared/types";
import { stopHeldKey } from "../held-key";
import {
  closeEdit,
  deleteMessage,
  saveEdit,
  requestVersion,
  reviewEdit,
  typeEdit,
  useEdit,
} from "../own-messages";
import type { Edit } from "../own-messages";
import { onPostgres, serves } from "../served";
import { isMine, useStore } from "../store";
import type { State } from "../store";
import type { useRequestFocus } from "../use-request-focus";
import { Modal } from "./Modal";
import { Icon } from "./ui";

const conversationOf = (s: State, message: Message) =>
  s.conversations.find((c) => c.id === message.conversationId);

// Whether this message is the reader's to change here.
export const changeable = (s: State, message: Message): boolean =>
  onPostgres() &&
  serves("deleteMessage") &&
  message.deletedAt === undefined &&
  message.author.kind === "person" &&
  isMine(s, message.author);

// Deleting goes for everyone and can't be undone. In a private conversation it
// takes the summary written since too (forgetPrivateSummary, message-edits.ts).
function AskToDelete({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}): ReactNode {
  const [deleting, setDeleting] = useState(false);
  const summaryToo = useStore((s) => {
    const conversation = conversationOf(s, message);
    return (
      conversation?.kind === "dm" &&
      message.threadId === undefined &&
      (conversation.summary ?? "") !== "" &&
      (conversation.summaryAt ?? 0) >= message.at
    );
  });
  const remove = async (): Promise<void> => {
    setDeleting(true);
    // Once it's gone, so is this: the message has nothing to change any more.
    await deleteMessage(message.id);
    onClose();
  };
  return (
    <Modal title={L("ui.ownMessage.deleteTitle")} onClose={onClose}>
      <p className="small modal__lead">
        {message.version
          ? L("ui.ownMessage.allVersions")
          : L("ui.ownMessage.deleteBody")}
      </p>
      {summaryToo && (
        <p className="small modal__lead">
          {L("ui.ownMessage.deleteSummaryToo")}
        </p>
      )}
      <footer className="modal__foot">
        <span className="grow" />
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={onClose}
        >
          {L("ui.conversation.cancel")}
        </button>
        <button
          type="button"
          className="btn btn--danger btn--sm"
          disabled={deleting}
          onClick={() => {
            void remove();
          }}
        >
          {L("ui.ownMessage.deleteConfirm")}
        </button>
      </footer>
    </Modal>
  );
}

// Changing and deleting a message of mine, under it. Nothing new is written in a
// channel set aside: there, only deleting.
export function OwnMessageTools({
  editRef,
  message,
  onEdit,
}: {
  editRef: RefCallback<HTMLElement>;
  message: Message;
  onEdit: () => void;
}): ReactNode {
  const [asking, setAsking] = useState(false);
  // The Enter that closed the field may still be down as "Edit" has the focus.
  const pressedOn = useRef(new Map<string, EventTarget>());
  const setAside = useStore(
    (s) => conversationOf(s, message)?.archived === true
  );
  return (
    <>
      {!setAside && (
        <button
          ref={editRef}
          type="button"
          className="msg__copy"
          title={L("ui.ownMessage.edit")}
          aria-label={L("ui.ownMessage.edit")}
          onClick={onEdit}
          onKeyDown={(e) => {
            stopHeldKey(e, pressedOn.current);
          }}
        >
          <Icon name="edit" size={15} />
        </button>
      )}
      <button
        type="button"
        className="msg__copy"
        title={L("ui.ownMessage.delete")}
        aria-label={L("ui.ownMessage.delete")}
        aria-haspopup="dialog"
        onClick={() => {
          setAsking(true);
        }}
      >
        <Icon name="trash" size={15} />
      </button>
      {/* Over the page: the message is a layer of its own. */}
      {asking &&
        createPortal(
          <AskToDelete
            message={message}
            onClose={() => {
              setAsking(false);
            }}
          />,
          document.body
        )}
    </>
  );
}

// Who has the focus in the field and its buttons, for "Edit" to take it as they go.
type EditFocus = Pick<ReturnType<typeof useRequestFocus>, "onBlur" | "onFocus">;

// Its row takes the field away as it closes, before this is ever drawn.
const CLOSED: Edit = { text: "" };

// The message's words, open to change where they are. Enter saves, Shift+Enter
// goes to a new line and Esc leaves them as they were.
function EditOwnMessage({
  focus: { onBlur, onFocus },
  hasFiles,
  askedRef,
  message,
}: {
  focus: EditFocus;
  hasFiles: boolean;
  askedRef: RefObject<boolean>;
  message: Message;
}): ReactNode {
  const { review, save: sent, text } = useEdit(message.id) ?? CLOSED;
  const saving = sent !== undefined;
  const field = useRef<HTMLTextAreaElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  // "Save" is off while the server is to answer, and then the focus goes from it.
  const wasOnSave = useRef(false);
  // The Enter that opened the field, or that the server refused, may still be down.
  const pressedOn = useRef(new Map<string, EventTarget>());
  const hint = useId();
  const canAsk = useStore(
    (s) => serves("showVersion") && conversationOf(s, message)?.pair !== true
  );
  const ready =
    !saving && review === undefined && (text.trim() !== "" || hasFiles);
  useEffect(() => {
    // Back with its row, it takes nobody from what they went on to.
    if (!askedRef.current) {
      return;
    }
    askedRef.current = false;
    const { current } = field;
    current?.focus();
    current?.setSelectionRange?.(current.value.length, current.value.length);
  }, [askedRef]);
  useEffect(() => {
    if (
      !saving &&
      wasOnSave.current &&
      document.activeElement === document.body
    ) {
      saveButton.current?.focus({ preventScroll: true });
    }
  }, [saving]);
  const leave = (): void => {
    closeEdit(message.id);
  };
  const save = (): void => {
    if (ready) {
      wasOnSave.current = document.activeElement === saveButton.current;
      void saveEdit(message);
    }
  };
  const submit = (e: SubmitEvent): void => {
    e.preventDefault();
    save();
  };
  const hold = (e: KeyboardEvent): void => {
    stopHeldKey(e, pressedOn.current);
  };
  const press = (e: KeyboardEvent): void => {
    hold(e);
    if (e.nativeEvent.isComposing) {
      return;
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      // Still held, it may be the press that gave up on a character.
      if (!e.repeat) {
        leave();
      }
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) {
        save();
      }
    }
  };
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- It only follows where the focus is among what it holds.
    <form
      className="msg__edit"
      onBlur={onBlur}
      onFocus={onFocus}
      onSubmit={submit}
    >
      <textarea
        ref={field}
        aria-label={L("ui.ownMessage.field")}
        aria-describedby={hint}
        rows={Math.min(10, text.split("\n").length + 1)}
        value={text}
        onChange={(e) => {
          typeEdit(message.id, e.target.value);
        }}
        onKeyDown={press}
      />
      <span id={hint} className="muted small">
        {L(canAsk ? "ui.ownMessage.history" : "ui.ownMessage.hint")}
      </span>
      {review !== undefined && (
        <div className="small">
          <p>{L("ui.ownMessage.reviewSelected")}</p>
          {review !== null && <blockquote>{review.text}</blockquote>}
          <button
            type="button"
            className="btn btn--ghost btn--xs"
            onKeyDown={hold}
            onClick={() => {
              void reviewEdit(message);
            }}
          >
            {L(
              review === null
                ? "ui.ownMessage.readSelected"
                : "ui.ownMessage.editSelected"
            )}
          </button>
        </div>
      )}
      <div className="msg__edit-row">
        <button type="button" className="link" onClick={leave}>
          {L("ui.conversation.cancel")}
        </button>
        {canAsk && (
          <button
            type="button"
            className="btn btn--ghost btn--xs"
            disabled={saving || review !== undefined || !text.trim()}
            onKeyDown={hold}
            onClick={() => {
              void requestVersion(message, { text: text.trim() });
            }}
          >
            {L("ui.ownMessage.again")}
          </button>
        )}
        <button
          ref={saveButton}
          type="submit"
          className="btn btn--primary btn--xs"
          disabled={!ready}
          onKeyDown={hold}
        >
          {L("ui.ownMessage.save")}
        </button>
      </div>
    </form>
  );
}

// That its words are not the first ones, and since when.
function EditedMark({ message }: { message: Message }): ReactNode {
  const mine = useStore(
    (s) =>
      isMine(s, message.author) && conversationOf(s, message)?.archived !== true
  );
  const [busy, setBusy] = useState(false);
  if (mine && message.version && serves("showVersion")) {
    const { n, of } = message.version;
    const arrow = (to: number, label: string) => (
      <button
        type="button"
        className="icon-btn icon-btn--sm"
        title={label}
        aria-label={label}
        disabled={busy || to < 1 || to > of}
        onClick={() => {
          setBusy(true);
          void requestVersion(message, { n: to }).finally(() => {
            setBusy(false);
          });
        }}
      >
        <Icon name={to < n ? "chevronBack" : "chevron"} size={13} />
      </button>
    );
    return (
      <span
        className="msg__versions"
        role="group"
        aria-label={L("ui.messageMenu.versionNOfTotal", { n, total: of })}
      >
        {arrow(n - 1, L("ui.messageMenu.earlierVersion"))}
        <span aria-hidden="true">
          {n}/{of}
        </span>
        {arrow(n + 1, L("ui.messageMenu.laterVersion"))}
      </span>
    );
  }
  if (message.editedAt === undefined) {
    return null;
  }
  const at = new Date(message.editedAt).toLocaleString(locale(), {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <span className="msg__edited" title={L("ui.ownMessage.editedAt", { at })}>
      {L("ui.ownMessage.edited")}
    </span>
  );
}

// A message's words as it was left: the ones it has, with a mark when they are not the first, and a line for the files
// taken away to make room; open to change; or what stands where they were.
export function MessageWords({
  children,
  editing,
  focus,
  hasFiles,
  askedRef,
  message,
}: {
  children: ReactNode;
  editing: boolean;
  focus: EditFocus;
  hasFiles: boolean;
  // "Edit" was pressed in this row, and its field hasn't taken the focus yet.
  askedRef: RefObject<boolean>;
  message: Message;
}): ReactNode {
  if (message.deletedAt !== undefined) {
    return <p className="msg__gone">{L("ui.ownMessage.deleted")}</p>;
  }
  if (editing) {
    return (
      <EditOwnMessage
        focus={focus}
        message={message}
        hasFiles={hasFiles}
        askedRef={askedRef}
      />
    );
  }
  return (
    <>
      {children}
      {message.filesRemoved !== undefined && (
        <p className="msg__gone">
          {L("ui.ownMessage.filesRemoved", { count: message.filesRemoved })}
        </p>
      )}
      <EditedMark message={message} />
    </>
  );
}
