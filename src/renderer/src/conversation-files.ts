// The files already in a conversation that the person may let the agents a
// message calls open, in the composer (docs/postgres-agents.md, "A file already
// in the conversation"): those of the messages on this page, where it is being
// written, whoever sent them. None is chosen until the person does, one by one,
// for this message and those agents. The server decides what goes; this only
// offers it.
import { useState } from "react";

import { isZip, opensWithout } from "../../shared/agent-files";
import type { DocumentChoice } from "../../shared/chosen-documents";
import type { Artifact, Message } from "../../shared/types";
import type { FilesReach } from "./files-choice";
import { conversationIndex, repliesOf, timelineOf, useStore } from "./store";
import type { State } from "./store";

export interface ConversationFile extends Pick<
  Artifact,
  "id" | "kind" | "name"
> {
  at: number;
  author: Message["author"];
}

const filesOf = (messages: readonly Message[]): ConversationFile[] =>
  messages.toReversed().flatMap(({ at, attachments, author }) =>
    author.kind === "person" || author.kind === "agent"
      ? (attachments ?? []).map(({ id, kind, name }) => ({
          at,
          author,
          id,
          kind,
          name,
        }))
      : []
  );

const read = new WeakMap<readonly Message[], ConversationFile[]>();
const listed = (messages: readonly Message[]): ConversationFile[] => {
  const files = read.get(messages) ?? filesOf(messages);
  read.set(messages, files);
  return files;
};

// The same list while it says the same, so what an answer writes meanwhile
// doesn't draw the field again.
const NONE: ConversationFile[] = [];
const said = new Map<string, ConversationFile[]>();
const filesIn = (
  s: State,
  conversationId: string,
  threadId: string | undefined
): ConversationFile[] => {
  // What started a thread is read there too.
  const root =
    threadId === undefined
      ? undefined
      : conversationIndex(s, conversationId).byId.get(threadId);
  const now =
    threadId === undefined
      ? listed(timelineOf(s, conversationId))
      : [
          ...listed(repliesOf(s, conversationId, threadId)),
          ...filesOf(root === undefined ? [] : [root]),
        ];
  const place = threadId ?? conversationId;
  const before = said.get(place) ?? NONE;
  if (
    before.length === now.length &&
    before.every((file, i) => file.id === now[i]?.id)
  ) {
    return before;
  }
  said.set(place, now);
  return now;
};

// The newest first. `on`: where a message calls an agent that answers.
export const useConversationFiles = (
  conversationId: string,
  threadId: string | undefined,
  on: boolean
): ConversationFile[] =>
  useStore((s) => (on ? filesIn(s, conversationId, threadId) : NONE));

// Those that every one of them opens. `everywhere`: each has a computer.
export const openable = (
  files: readonly ConversationFile[],
  everywhere: boolean
): ConversationFile[] =>
  files.filter((f) =>
    isZip(f.name) ? f.author.kind === "person" : everywhere || opensWithout(f)
  );

// How far they go, with so many of these agents having a computer.
export const reachHere = (computers: number, agents: number): FilesReach => {
  if (computers === agents) {
    return "computers";
  }
  return computers > 0 ? "mixed" : "read";
};

// The choice as it goes with a message: these files, to these agents.
// `refused` hears why the server took none, and answers whether the message
// field is there to say so. `again`: the agents it calls changed, so it takes
// a new choice.
export interface ChosenLeave {
  zip?: boolean;
  // Versions of files of Documents (chosen-documents.ts), which go the same way.
  documents?: readonly DocumentChoice[];
  files: readonly string[];
  refused: (why: string, again: boolean) => boolean;
  // Those of them that the person was told have a computer.
  there: readonly string[];
  to: readonly string[];
}

// What the choice is made for.
interface Place {
  // Another conversation has another one.
  draft: object;
  files: readonly ConversationFile[];
  text: string;
  // Those of them with a computer.
  there: string;
  to: string;
}

const isSame = (last: Place, now: Place): boolean =>
  last.draft === now.draft && last.there === now.there && last.to === now.to;

interface Held {
  cleared: boolean;
  ids: readonly string[];
  now: Place;
}

// It goes, whole, once the message calls other agents, one of them gets or
// loses a computer, or one of the files is no longer there. When nothing the
// person did tells them so, `cleared` says it (as files-choice.ts does).
export function useChosenFiles(now: Place) {
  const [last, setLast] = useState<Held>({ cleared: false, ids: [], now });
  let held = last;
  const live = last.ids.length > 0 || last.cleared;
  const there = new Set(now.files.map((f) => f.id));
  if (!isSame(last.now, now) || last.ids.some((id) => !there.has(id))) {
    const theirs =
      last.now.draft !== now.draft ||
      (last.now.to !== now.to && last.now.text !== now.text);
    held = { cleared: live && !theirs, ids: [], now };
    setLast(held);
  } else if (live && last.now.text !== now.text) {
    held = { ...last, now };
    setLast(held);
  }
  const drop = (): void => {
    setLast((current) => ({ ...current, cleared: false, ids: [] }));
  };
  return {
    choose: (id: string, on: boolean): void => {
      // As the list has them, whatever the order of the ticks: the same choice is
      // the same message sent again (Attachments.tsx).
      const ids = now.files
        .map((f) => f.id)
        .filter((one) => (one === id ? on : held.ids.includes(one)));
      setLast({ cleared: false, ids, now });
    },
    cleared: held.cleared,
    // The server said no: these agents aren't those it was made for.
    drop,
    ids: held.ids,
    // Told of a send as it starts, to go once it went. One made meanwhile is for
    // the next message.
    sent: async (sending: Promise<boolean>): Promise<boolean> => {
      const went = await sending;
      if (went) {
        setLast((current) =>
          current.ids === held.ids
            ? { ...current, cleared: false, ids: [] }
            : current
        );
      }
      return went;
    },
  };
}
