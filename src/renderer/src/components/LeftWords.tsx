// What the person wrote in the open to-do that isn't saved and is in no field any more: another device had changed the
// same words by the time the page came back, or the server said no (../to-do-saves.ts). It stays here, over what the
// to-do says now, until they save it or let it go.
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { dropLeftWords, useLeftWords } from "../to-do-saves";
import type { ToDoTexts } from "../to-do-saves";

export const LeftWords = ({
  fixed,
  id,
  onDrop,
  onKeep,
}: {
  // Nothing can be changed in the to-do now.
  fixed: boolean;
  id: string;
  // The fields go on as they are.
  onDrop: (texts: ToDoTexts) => void;
  // Puts them back in their fields and saves them.
  onKeep: (texts: ToDoTexts) => void;
}): ReactNode => {
  const texts = useLeftWords().get(id)?.texts;
  if (!texts) {
    return null;
  }
  return (
    <div className="bd-box bad tb-clash" role="alert" tabIndex={-1}>
      <p>{L("ui.board.leftWords")}</p>
      <blockquote>
        {texts.title !== undefined && <b>{texts.title}</b>}
        {texts.notes !== undefined && (
          <span>{texts.notes || L("ui.agentPage.blank")}</span>
        )}
      </blockquote>
      <div className="bd-acts">
        <button
          className="bd-btn soft sm"
          onClick={({ currentTarget }) => {
            // The keyboard stays in the to-do once this button is gone.
            currentTarget
              .closest<HTMLElement>('[role="dialog"]')
              ?.focus({ preventScroll: true });
            onDrop(texts);
            dropLeftWords(id);
          }}
          type="button"
        >
          {L("ui.conversation.discard")}
        </button>
        <button
          className="bd-btn ink sm"
          disabled={fixed}
          onClick={() => {
            onKeep(texts);
            dropLeftWords(id);
          }}
          type="button"
        >
          {L("ui.teamBoard.keepMine")}
        </button>
      </div>
    </div>
  );
};
