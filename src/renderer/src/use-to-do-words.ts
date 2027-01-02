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
import {
  isKnownText,
  keepToDoWords,
  latestToDo,
  leaveWords,
  lostWords,
} from "./to-do-saves";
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
// An empty title keeps the one there is. With words on their way, the ones put back as they were come after those. So
// they do after the ones whose answer was `lost`, which the server may have, and there the title there is, too.
const toSave = (
  { notes, title }: Words,
  lost: ToDoTexts,
  onItsWay: ToDoTexts = {}
): ToDoTexts => {
  const sent = { ...lost, ...onItsWay };
  const isDue = (field: Field, words: Written): boolean =>
    isWritten(field, words) || sent[field] !== undefined;
  const isEmpty = title?.text.trim() === "";
  return {
    ...(title && !isEmpty && isDue("title", title)
      ? { title: tidy("title", title.text) }
      : {}),
    ...(title && isEmpty && lost.title !== undefined
      ? { title: tidy("title", title.over) }
      : {}),
    ...(notes && isDue("notes", notes)
      ? { notes: tidy("notes", notes.text) }
      : {}),
  };
};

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
    const lost = lostWords(t);
    const onItsWay = saving.current ? toSave(saving.current.words, lost) : {};
    const over = {
      ...(words.notes && { notes: words.notes.over }),
      ...(words.title && { title: words.title.over }),
    };
    keepToDoWords(t, toSave(words, lost, onItsWay), over, panel.current);
  };
  const wordsToSave = (): ToDoTexts => toSave(unsaved.current, lostWords(t));
  const isSaved = (): boolean => Object.keys(wordsToSave()).length === 0;
  const write = (field: Field, text: string): void => {
    const over = unsaved.current[field]?.over ?? shown[field];
    // Put back as the to-do is, with nothing on its way that would change it, nor sent and never answered, there is
    // nothing written.
    const none =
      !saving.current &&
      lostWords(t)[field] === undefined &&
      text === now[field];
    keep({ ...unsaved.current, [field]: none ? undefined : { over, text } });
  };
  // A field with nothing left to save shows the to-do again.
  const settle = ({ notes, title }: Words): void => {
    keep({
      ...(notes && stays("notes", notes, notesRef.current) ? { notes } : {}),
      ...(title && stays("title", title, titleRef.current) ? { title } : {}),
    });
  };

  // The to-do says another thing than what the words were written over. When it is their own, saved with its answer lost,
  // they go on over that: put back as they were before, they are still to be saved. When it came from another device,
  // nothing but such a space gives way to it. While words are on their way, the change is theirs.
  const follow = (to: Pick<Task, Field>): void => {
    if (saving.current) {
      return;
    }
    const after = (field: Field): Written | undefined => {
      const words = unsaved.current[field];
      const says = to[field] ?? "";
      if (!words || tidy(field, words.over) === tidy(field, says)) {
        return words;
      }
      const isOwn =
        tidy(field, words.text) === tidy(field, says) ||
        isKnownText(t, field, says);
      if (isOwn) {
        return { ...words, over: says };
      }
      return isWritten(field, words) ? words : undefined;
    };
    const notes = after("notes");
    const title = after("title");
    if (notes !== unsaved.current.notes || title !== unsaved.current.title) {
      keep({ notes, title });
    }
  };
  const passBy = useEffectEvent(follow);
  useLayoutEffect(() => {
    passBy({ notes: t.notes, title: t.title });
  }, [t.notes, t.title]);

  const send = async (): Promise<boolean> => {
    const sent = wordsToSave();
    const kept = await save(sent);
    saving.current = null;
    if (!kept) {
      // A list may have come meanwhile.
      follow(latestToDo(t));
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
    if (isSaved()) {
      settle(unsaved.current);
      return true;
    }
    const done = send();
    saving.current = { done, words: unsaved.current };
    return await done;
  };
  const leave = async (): Promise<boolean> =>
    (await leaveField()) && (isSaved() || (await leave()));

  // Another screen may take its place with the keyboard still in a field, which then says nothing of being left.
  const goAway = useEffectEvent(async (): Promise<void> => {
    if (getState().tasks?.some(({ id }) => id === t.id) !== true) {
      // Nothing more is asked of a to-do that went. Of the words on their way, the answer says what became.
      await saving.current?.done;
    } else if (await leave()) {
      return;
    }
    leaveWords(t, wordsToSave(), panel.current);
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
