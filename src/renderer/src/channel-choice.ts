// What a person picks in a channel's windows (components/Dialogs.tsx) and in a group's sheets (components/leve/team/
// Group.tsx): its agents, who reads it, who looks after it next, its name and topic and where its agents answer. They keep
// only what the person turned, picked or typed, over what the channel has now: what someone else changes while it is open
// shows there, and saving sends nothing of theirs.
import { useState } from "react";

import type { Conversation } from "../../shared/types";
import { saved, shown, toSave, typed } from "./channel-text";
import type { TextEdit } from "./channel-text";

export interface Choice {
  // Who comes in and who goes out, or nothing to save.
  change: { add?: string[]; remove?: string[] } | undefined;
  has: (id: string) => boolean;
  turn: (id: string, on: boolean) => void;
}

export const useChoice = (members: string[]): Choice => {
  const [turned, setTurned] = useState<ReadonlyMap<string, boolean>>(new Map());
  const those = (on: boolean): string[] =>
    [...turned].flatMap(([id, to]) => (to === on ? [id] : []));
  const [add, remove] = [those(true), those(false)];
  return {
    change:
      turned.size > 0
        ? {
            ...(add.length > 0 && { add }),
            ...(remove.length > 0 && { remove }),
          }
        : undefined,
    has: (id) => turned.get(id) ?? members.includes(id),
    turn: (id, on) => {
      const next = new Map(turned);
      // Turned back to what the channel has, there is nothing to save of it.
      if (on === members.includes(id)) {
        next.delete(id);
      } else {
        next.set(id, on);
      }
      setTurned(next);
    },
  };
};

// Opening a channel to everyone (null) or closing it to these people is asked by itself; any other change says only who
// comes in and who goes out of a closed one.
export type PeopleChange =
  | { people: string[] | null }
  | { add?: string[]; remove?: string[] };

export interface PeopleChoice extends Omit<Choice, "change"> {
  change: PeopleChange | undefined;
  everyone: boolean;
  // A closed channel that had someone else never opens again.
  locked: boolean;
  setEveryone: (on: boolean) => void;
}

export const usePeopleChoice = (
  { people }: Pick<Conversation, "people">,
  you: string
): PeopleChoice => {
  const { change, has, turn } = useChoice((people ?? []).map((p) => p.id));
  // What this person turned it to, while it isn't what the channel is.
  const [turned, setTurned] = useState<boolean>();
  const open = people === undefined;
  const locked = (people?.length ?? 0) > 1;
  const everyone = !locked && (turned ?? open);
  const asked = (): PeopleChange | undefined => {
    if (everyone) {
      return open ? undefined : { people: null };
    }
    // Whoever closes it stays in it: closing someone else's open channel doesn't shut them out of it.
    return open ? { people: [you, ...(change?.add ?? [])] } : change;
  };
  return {
    change: asked(),
    everyone,
    has,
    locked,
    setEveryone: (on) => {
      setTurned(on === open ? undefined : on);
    },
    turn,
  };
};

export interface NextKeeper {
  // Someone who is in the channel now, or "" while its keeper is alone there.
  next: string;
  pick: (id: string) => void;
}

// Who looks after a closed channel once its keeper (`you`) leaves it or hands it on: whoever they picked, while in it,
// or else whoever has been in it the longest.
export const useNextKeeper = (
  { people }: Pick<Conversation, "people">,
  you: string
): NextKeeper => {
  const [picked, setPicked] = useState<string>();
  const others = (people ?? []).filter((p) => p.id !== you);
  const next = others.find((p) => p.id === picked) ?? others[0];
  return { next: next?.id ?? "", pick: setPicked };
};

export interface TextField {
  // What the channel has once this is saved: what the person changed it to, or else what is there now.
  next: string;
  // The server took it as it was: saving again, after a no to something else, doesn't send it once more.
  taken: () => void;
  type: (text: string) => void;
  value: string;
}

// The name, the label or the topic of a channel (channel-text.ts), over what it is `now`.
export const useText = (now: string): TextField => {
  const [edit, setEdit] = useState<TextEdit>();
  return {
    next: toSave(edit, now) ?? now,
    taken: () => {
      if (edit) {
        setEdit((later) => saved(later, edit.text.trim()));
      }
    },
    type: (text) => {
      setEdit((before) => typed(before, text, now));
    },
    value: shown(edit, now),
  };
};

export interface Switch {
  on: boolean;
  taken: () => void;
  turn: (on: boolean) => void;
}

// Something of a channel that is one way or the other, as where its agents answer, over how it is `now`.
export const useSwitch = (now: boolean): Switch => {
  // What this person turned it to, while it isn't what the channel has.
  const [turned, setTurned] = useState<boolean>();
  const on = turned ?? now;
  return {
    on,
    taken: () => {
      setTurned((later) => (later === on ? undefined : later));
    },
    turn: (to) => {
      setTurned(to === now ? undefined : to);
    },
  };
};
