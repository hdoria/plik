// The files of Documents that the person may give to the agents a message calls,
// in the composer, each in the version they choose (docs/postgres-agents.md, "A
// file of Documents"). None goes until they choose it, for this message and
// those agents. The server says which there are and decides what goes; this only
// offers it.
import { useEffect, useEffectEvent, useState } from "react";

import { opensWithout } from "../../shared/agent-files";
import type {
  DocumentChoice,
  DocumentOffer,
} from "../../shared/chosen-documents";
import { call } from "./rpc";

export interface PickedDocument {
  file: DocumentOffer;
  version: number;
}

// Whether every one of those agents opens it. `everywhere`: each has a computer.
export const opensFor = (file: DocumentOffer, everywhere: boolean): boolean =>
  everywhere || opensWithout(file);

// What the choice is made for.
interface Place {
  conversationId: string;
  // Another conversation has another one.
  draft: object;
  // Whether a message there calls an agent that answers.
  on: boolean;
  // The person lets the DM's agent read their own files with this request.
  personal: boolean;
  text: string;
  // Those of the agents with a computer.
  there: string;
  // The agents.
  to: string;
}

const isSame = (last: Place, now: Place): boolean =>
  last.draft === now.draft &&
  last.on === now.on &&
  last.there === now.there &&
  last.to === now.to;

interface Held {
  cleared: boolean;
  now: Place;
  picks: readonly PickedDocument[];
}

// What the list shows: nothing yet, or that it couldn't be read.
export type OfferedDocuments = readonly DocumentOffer[] | "failed" | undefined;

const WAIT_MS = 200;

const read = async (
  { conversationId, personal, to }: Place,
  more: { ids?: string[]; q?: string }
): Promise<DocumentOffer[]> =>
  await call("documentsForAgents", {
    agentIds: to.split(" "),
    conversationId,
    ...(personal ? { personal } : {}),
    ...more,
  });

// It goes, whole, once the message calls other agents or one of them gets or
// loses a computer, and a file of the person's own with the leave for those.
// When nothing they did tells them so, `cleared` says it.
// `opens`: told as the list opens.
export function useChosenDocuments(now: Place, opens: () => void) {
  const [last, setLast] = useState<Held>({ cleared: false, now, picks: [] });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<OfferedDocuments>();
  // Read again: a choice was refused, and the files may not be what it says.
  const [again, setAgain] = useState(0);
  let held = last;
  const live = last.picks.length > 0 || last.cleared;
  const own = !now.personal && last.picks.some(({ file }) => file.personal);
  if (!isSame(last.now, now)) {
    const theirs =
      last.now.draft !== now.draft ||
      (last.now.to !== now.to && last.now.text !== now.text);
    held = { cleared: live && !theirs, now, picks: [] };
    setLast(held);
  } else if (own) {
    const picks = last.picks.filter(({ file }) => file.personal !== true);
    held = { cleared: true, now, picks };
    setLast(held);
  } else if (live && last.now.text !== now.text) {
    held = { ...last, now };
    setLast(held);
  }
  const { conversationId, on, personal, to } = now;
  const list = useEffectEvent(
    async (wanted: () => boolean, q: string): Promise<void> => {
      let found: OfferedDocuments = "failed";
      try {
        found = await read(now, { q });
      } catch {
        // The list says so.
      }
      if (wanted()) {
        setFiles(found);
      }
    }
  );
  const shows = open && on;
  useEffect(() => {
    let still = shows;
    const later = setTimeout(
      () => {
        if (still) {
          void list(() => still, query);
        }
      },
      query === "" ? 0 : WAIT_MS
    );
    return () => {
      still = false;
      clearTimeout(later);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each of these makes the list another one
  }, [again, conversationId, personal, query, shows, to]);

  // The server took none of the message. What is still there as it was chosen
  // stays, and the list says the rest.
  const check = async (): Promise<void> => {
    const { picks } = held;
    let there: DocumentOffer[] = [];
    try {
      there = await read(now, { ids: picks.map(({ file }) => file.id) });
    } catch {
      // Nothing says that they are there.
    }
    setLast((current) =>
      current.picks === picks
        ? {
            ...current,
            picks: picks.filter(({ file, version }) =>
              there.some(
                (one) =>
                  one.id === file.id &&
                  one.current === file.current &&
                  one.versions.some(({ n }) => n === version)
              )
            ),
          }
        : current
    );
    setAgain((n) => n + 1);
  };

  return {
    choices: held.picks.map(({ file, version }): DocumentChoice => ({
      current: file.current,
      id: file.id,
      version,
    })),
    // This version of it, or none of it.
    choose: (file: DocumentOffer, version: number | undefined): void => {
      const others = held.picks.filter((one) => one.file.id !== file.id);
      const picks =
        version === undefined
          ? others
          : [...others, { file, version }].toSorted((a, b) =>
              a.file.id.localeCompare(b.file.id)
            );
      setLast({ cleared: false, now, picks });
    },
    cleared: held.cleared,
    files: shows ? files : undefined,
    open: shows,
    picks: held.picks,
    query,
    // `others`: these agents aren't those it was made for.
    refused: (others: boolean): void => {
      if (held.picks.length === 0) {
        return;
      }
      if (others) {
        setLast((current) => ({ ...current, cleared: false, picks: [] }));
        return;
      }
      setOpen(true);
      void check();
    },
    search: setQuery,
    // Told of a send as it starts, to take what it took once it went. One made
    // meanwhile is for the next message. The leave for the person's own goes
    // with the words, a moment before.
    sent: async (sending: Promise<boolean>): Promise<boolean> => {
      const went = await sending;
      if (went) {
        setLast((current) => ({
          ...current,
          cleared: false,
          picks: current.picks.filter((one) => !held.picks.includes(one)),
        }));
        setOpen(false);
      }
      return went;
    },
    show: (wanted: boolean): void => {
      if (wanted) {
        opens();
      }
      setOpen(wanted);
      setFiles(undefined);
    },
  };
}
export type ChosenDocuments = ReturnType<typeof useChosenDocuments>;
