// The files already in the conversation, by the message field, for the person
// to let the agents this message calls open some of them
// (src/renderer/src/conversation-files.ts). Closed, it says which ones go and
// to whom, and what of them the AI service gets.
import { useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { L, locale } from "../../../shared/lang";
import type { ConversationFile } from "../conversation-files";
import { agentById, isMine, personName, useStore } from "../store";
import { Icon, time } from "./ui";

interface FileChoiceProps {
  checked: boolean;
  file: ConversationFile;
  onChange: (on: boolean) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

// Who sent it, and when: two may have the same name.
function FileChoice({
  checked,
  file,
  onChange,
  onKeyDown,
}: FileChoiceProps): ReactNode {
  const { at, author, name } = file;
  const mine = useStore((s) => isMine(s, author));
  const from = useStore((s) => {
    if (author.kind === "agent") {
      return agentById(s, author.id)?.name ?? L("ui.store.someone");
    }
    return author.kind === "person" ? personName(s, author.id ?? "") : "";
  });
  return (
    <label className="composer__pick">
      <input
        checked={checked}
        name="chosenFiles"
        onChange={(event) => {
          onChange(event.target.checked);
        }}
        onKeyDown={onKeyDown}
        type="checkbox"
      />
      <span className="composer__pick-text">
        <span>{name}</span>
        <span className="composer__hint">
          {mine
            ? L("ui.conversationFiles.mine", { time: time(at) })
            : L("ui.conversationFiles.from", { name: from, time: time(at) })}
        </span>
      </span>
    </label>
  );
}

interface ComposerFilesProps {
  chosen: readonly string[];
  files: readonly ConversationFile[];
  hint: string;
  onChoose: (id: string, on: boolean) => void;
  // Whether there are messages from before those on the page.
  older: boolean;
  // Who they go to.
  who: string;
}

export function ComposerFiles({
  chosen,
  files,
  hint,
  onChoose,
  older,
  who,
}: ComposerFilesProps): ReactNode {
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const picked = files.filter((file) => chosen.includes(file.id));
  // Nothing else that Escape closes goes with it.
  const closes = (event: KeyboardEvent): void => {
    if (open && event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
    }
  };
  return (
    <div className="composer__consent composer__files">
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        className="link composer__hint"
        onClick={() => {
          setOpen(!open);
        }}
        onKeyDown={closes}
        ref={button}
        type="button"
      >
        <Icon name="doc" size={13} /> {L("ui.conversationFiles.open")}
      </button>
      {open && (
        <fieldset aria-describedby={`${id}-hint`} id={id}>
          <legend className="composer__hint">
            {L("ui.conversationFiles.legend", { name: who })}
          </legend>
          <div className="composer__picks">
            {files.map((file) => (
              <FileChoice
                checked={chosen.includes(file.id)}
                file={file}
                key={file.id}
                onChange={(on) => {
                  onChoose(file.id, on);
                }}
                onKeyDown={closes}
              />
            ))}
          </div>
          <p className="composer__hint" id={`${id}-hint`}>
            {hint} {older && L("ui.conversationFiles.older")}
          </p>
        </fieldset>
      )}
      {!open && picked.length > 0 && (
        <p className="composer__hint" data-hint="chosen-files">
          {L("ui.conversationFiles.picked", {
            files: new Intl.ListFormat(locale(), {
              type: "conjunction",
            }).format(picked.map((file) => file.name)),
            name: who,
          })}{" "}
          {hint}
        </p>
      )}
    </div>
  );
}
