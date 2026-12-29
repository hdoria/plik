// The title and the details of the to-do open beside the board (components/Board.tsx). Only what the person writes is
// kept here, and only until it is saved: a field with none of it shows the to-do as it is now, also when it changed on
// another device, and only what was written is saved, for the rest to stay as that device left it.
import { useRef, useState } from "react";
import type { RefObject } from "react";

import type { Task, TaskInput } from "../../shared/types";

// What a to-do is saved with, out of what it is when it goes.
export type Change = (now: Task) => TaskInput;

type Field = "notes" | "title";
// `over` is what the field said before: with the words put back as they were, nothing was written.
interface Written {
  over: string;
  text: string;
}
type Words = Partial<Record<Field, Written>>;

const NOTHING: Words = {};
// The spaces around a title are never kept.
const isWritten = (field: Field, words: Written | undefined): boolean =>
  words !== undefined &&
  (field === "title"
    ? words.text.trim() !== words.over.trim()
    : words.text !== words.over);
// An empty title keeps the one there is.
const toSave = (words: Words): Pick<Partial<TaskInput>, Field> => {
  const title = isWritten("title", words.title) ? words.title?.text.trim() : "";
  return {
    ...(title === undefined || title === "" ? {} : { title }),
    ...(words.notes && isWritten("notes", words.notes)
      ? { notes: words.notes.text }
      : {}),
  };
};
const isSaved = (words: Words): boolean =>
  Object.keys(toSave(words)).length === 0;

export interface ToDoWords {
  // Leaving a field saves what is written by then.
  leaveField: () => Promise<boolean>;
  // Leaving the to-do waits for all of it to be saved, also what is written meanwhile. Whether it could be.
  leave: () => Promise<boolean>;
  notes: string;
  notesRef: RefObject<HTMLTextAreaElement | null>;
  title: string;
  titleRef: RefObject<HTMLInputElement | null>;
  write: (field: Field, text: string) => void;
}

export const useToDoWords = (
  t: Task,
  save: (to: Change) => Promise<Task | undefined>
): ToDoWords => {
  const [written, setWritten] = useState(NOTHING);
  // The same, for what goes on after a wait, before the page is drawn again: all that isn't saved is here.
  const unsaved = useRef(NOTHING);
  // The save on its way, and the words as they were then: leaving a field and closing right after it save them once.
  const saving = useRef<{ done: Promise<boolean>; words: Words } | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const shown = {
    notes: written.notes?.text ?? t.notes ?? "",
    title: written.title?.text ?? t.title,
  };

  const keep = (words: Words): void => {
    unsaved.current = words;
    setWritten(words);
  };
  const write = (field: Field, text: string): void => {
    const over = unsaved.current[field]?.over ?? shown[field];
    keep({ ...unsaved.current, [field]: { over, text } });
  };
  // A field with nothing left to save shows the to-do again. Not the one with the keyboard: what it says would change
  // under the person's hands, if only for the space they just typed after a word.
  const settle = ({ notes, title }: Words): void => {
    const at = document.activeElement;
    keep({
      ...(notes && (isWritten("notes", notes) || at === notesRef.current)
        ? { notes }
        : {}),
      ...(title && (isWritten("title", title) || at === titleRef.current)
        ? { title }
        : {}),
    });
  };

  const send = async (): Promise<boolean> => {
    const sent = toSave(unsaved.current);
    const kept = await save((now) => ({
      id: now.id,
      title: now.title,
      ...sent,
    }));
    saving.current = null;
    if (!kept) {
      return false;
    }
    // The to-do says by now what was sent: that is what each field is written over.
    const { notes, title } = unsaved.current;
    settle({
      ...(notes && { notes: { ...notes, over: sent.notes ?? notes.over } }),
      ...(title && { title: { ...title, over: sent.title ?? title.over } }),
    });
    return true;
  };
  const leaveField = async (): Promise<boolean> => {
    const before = saving.current;
    if (before) {
      const went = await before.done;
      // Refused, what was written since then is another try, and the same words are not.
      return went || unsaved.current !== before.words
        ? await leaveField()
        : false;
    }
    if (isSaved(unsaved.current)) {
      settle(unsaved.current);
      return true;
    }
    const done = send();
    saving.current = { done, words: unsaved.current };
    return await done;
  };
  const leave = async (): Promise<boolean> =>
    (await leaveField()) && (isSaved(unsaved.current) || (await leave()));

  return { ...shown, leave, leaveField, notesRef, titleRef, write };
};
