// The title and the details of the to-do open beside the board (components/Board.tsx). Only what the person writes is
// kept here, and only until it is saved: a field with none of it shows the to-do as it is now, also when it changed on
// another device, and only what was written is saved, for the rest to stay as that device left it. Until then it is also
// in to-do-saves.ts, which brings it through a reload of the page.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import type { Task } from "../../shared/types";
import { getState } from "./store";
import { keepToDoWords, leaveWords } from "./to-do-saves";
import type { Panel, ToDoTexts, Wants } from "./to-do-saves";

type Field = "notes" | "title";
// `over` is what the field said before: with the words put back as they were, nothing was written.
interface Written {
  over: string;
  text: string;
}
type Words = Partial<Record<Field, Written | undefined>>;

const NOTHING: Words = {};
// As the server keeps it: no spaces around it, and one at a time in a title.
const tidy = (field: Field, text: string): string =>
  (field === "title" ? text.replaceAll(/\s+/gu, " ") : text).trim();
const isWritten = (field: Field, { over, text }: Written): boolean =>
  tidy(field, text) !== tidy(field, over);
// While the keyboard is in the field, the space just typed after a word stays for the next one, though it isn't kept.
const stays = (field: Field, words: Written, at: Element | null): boolean =>
  isWritten(field, words) ||
  (at === document.activeElement && words.text !== tidy(field, words.text));
// Nothing but such a space, over what the to-do no longer says.
const isPassed = (
  field: Field,
  words: Written | undefined,
  now: string
): boolean =>
  words !== undefined &&
  !isWritten(field, words) &&
  tidy(field, words.over) !== tidy(field, now);
// An empty title keeps the one there is. With words on their way, the ones put back as they were come after those.
const toSave = (
  { notes, title }: Words,
  onItsWay: ToDoTexts = {}
): ToDoTexts => ({
  ...(title &&
  (isWritten("title", title) || onItsWay.title !== undefined) &&
  title.text.trim() !== ""
    ? { title: tidy("title", title.text) }
    : {}),
  ...(notes && (isWritten("notes", notes) || onItsWay.notes !== undefined)
    ? { notes: tidy("notes", notes.text) }
    : {}),
});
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
  save: (wants: Wants) => Promise<Task | undefined>
): ToDoWords => {
  const [written, setWritten] = useState(NOTHING);
  // The same, for what goes on after a wait, before the page is drawn again: all that isn't saved is here.
  const unsaved = useRef(NOTHING);
  // The save on its way, and the words as they were then: leaving a field and closing right after it save them once.
  const saving = useRef<{ done: Promise<boolean>; words: Words } | null>(null);
  const panel = useRef<Panel>({ account: "", isGone: false });
  const titleRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const now = { notes: t.notes ?? "", title: t.title };
  const shown = {
    notes: written.notes?.text ?? now.notes,
    title: written.title?.text ?? now.title,
  };

  const keep = (words: Words): void => {
    unsaved.current = words;
    setWritten(words);
    const onItsWay = saving.current ? toSave(saving.current.words) : {};
    const over = {
      ...(words.notes && { notes: words.notes.over }),
      ...(words.title && { title: words.title.over }),
    };
    keepToDoWords(t, toSave(words, onItsWay), over, panel.current);
  };
  const write = (field: Field, text: string): void => {
    const over = unsaved.current[field]?.over ?? shown[field];
    // Put back as the to-do is, with nothing on its way that would change it, there is nothing written.
    const none = !saving.current && text === now[field];
    keep({ ...unsaved.current, [field]: none ? undefined : { over, text } });
  };
  // A field with nothing left to save shows the to-do again.
  const settle = ({ notes, title }: Words): void => {
    keep({
      ...(notes && stays("notes", notes, notesRef.current) ? { notes } : {}),
      ...(title && stays("title", title, titleRef.current) ? { title } : {}),
    });
  };

  // Such a space gives way when the field changes on another device. While words are on their way, the change is theirs.
  const passBy = useEffectEvent((to: Pick<Task, Field>): void => {
    const { notes, title } = unsaved.current;
    const passed = {
      notes: isPassed("notes", notes, to.notes ?? ""),
      title: isPassed("title", title, to.title),
    };
    if (!saving.current && (passed.notes || passed.title)) {
      keep({
        ...(notes && !passed.notes ? { notes } : {}),
        ...(title && !passed.title ? { title } : {}),
      });
    }
  });
  useLayoutEffect(() => {
    passBy({ notes: t.notes, title: t.title });
  }, [t.notes, t.title]);

  const send = async (): Promise<boolean> => {
    const sent = toSave(unsaved.current);
    const kept = await save(sent);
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

  // Another screen may take its place with the keyboard still in a field, which then says nothing of being left.
  const goAway = useEffectEvent(async (): Promise<void> => {
    if (getState().tasks?.some(({ id }) => id === t.id) !== true) {
      // The to-do itself went, and there is nowhere left to save them.
      keepToDoWords(t, {}, {}, panel.current);
    } else if (!(await leave())) {
      leaveWords(t, toSave(unsaved.current), panel.current);
    }
  });
  useEffect(() => {
    const here = panel.current;
    here.isGone = false;
    return () => {
      here.isGone = true;
      void goAway();
    };
  }, []);

  return { ...shown, leave, leaveField, notesRef, titleRef, write };
};
