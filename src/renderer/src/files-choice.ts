// The person's choice to send a message's files to the agents it calls, in the
// composer. It holds for the exact files, for whom they go to and for what the
// option said when it was ticked: another selection, agent or reach needs a new
// click. When someone else changed the reach, or took an agent from those it
// calls or brought one in, nothing the person did tells them that the tick
// went: `cleared` says so.
import { useState } from "react";

import { documentKind, isZip } from "../../shared/agent-files";

// How far the files go: pictures and PDFs alone, as the model sees them; the
// text of the documents too, which the server reads; that for some of the
// agents, and any file to the computer of the others; or any file, to the
// computer of each of them.
export type FilesReach = "seen" | "read" | "mixed" | "computers";

// What would go, and to whom.
export interface FilesOffer {
  items: readonly object[];
  reach: FilesReach;
  // Those of them with a computer.
  there: string;
  to: string;
}

export const stands = (chosen: FilesOffer, now: FilesOffer): boolean =>
  chosen.items === now.items &&
  chosen.to === now.to &&
  chosen.reach === now.reach &&
  // Mixed, whoever got a computer since would get every file.
  (now.reach !== "mixed" || chosen.there === now.there);

// What would go of what is attached to a message that calls these many agents,
// so many of them with a computer. Undefined: nothing that all of them can open.
export const filesReach = (
  attached: readonly { name: string; picture: boolean }[],
  computers: number,
  agents: number
): FilesReach | undefined => {
  if (agents > 0 && computers === agents) {
    return attached.length > 0 ? "computers" : undefined;
  }
  if (
    attached.some(
      (a) => !a.picture && (documentKind(a.name) !== undefined || isZip(a.name))
    )
  ) {
    return computers > 0 ? "mixed" : "read";
  }
  return attached.some((a) => a.picture || /\.pdf$/iu.test(a.name))
    ? "seen"
    : undefined;
};

// The choice as it goes with a message: the agents the option named, and any
// file they can open or pictures and PDFs only. The server refuses a message
// that calls any other agent (`FILES_OTHER_AGENTS`), and `refused` hears why.
// It answers whether the message field is there to say so.
export interface FilesLeave {
  zip?: boolean;
  any: boolean;
  refused: (why: string) => boolean;
  // Those of them that the option said get any file, on a computer.
  there: readonly string[];
  to: readonly string[];
}

// What the option says. A person has one computer at a time
// (src/core/postgres/computers.ts), so of several agents one runs code, and
// another that asks meanwhile answers without it.
export const filesWords = (
  reach: FilesReach,
  computers: number
): { hint: string; label: string } => {
  if (reach === "seen") {
    return {
      hint: "ui.postgresAgents.shareFilesHint",
      label: "ui.postgresAgents.shareFiles",
    };
  }
  if (reach === "read") {
    return {
      hint: "ui.postgresAgents.shareReadFilesHint",
      label: "ui.postgresAgents.shareAllFiles",
    };
  }
  if (reach === "mixed") {
    return {
      hint: "ui.postgresAgents.shareMixedFilesHint",
      label:
        computers > 1
          ? "ui.postgresAgents.shareAllFilesOneRuns"
          : "ui.postgresAgents.shareAllFiles",
    };
  }
  return computers > 1
    ? {
        hint: "ui.postgresAgents.shareAllFilesOneRunsHint",
        label: "ui.postgresAgents.shareAllFilesOneRuns",
      }
    : {
        hint: "ui.postgresAgents.shareAllFilesHint",
        label: "ui.postgresAgents.shareAllFiles",
      };
};

// The field being written.
interface Field {
  // Another conversation has another one.
  draft: object;
  text: string;
}

interface Held {
  chosen: boolean;
  cleared: boolean;
  field: Field;
  now: FilesOffer;
  // Whether the option is there at all.
  offered: boolean;
}

// Whether the person made the change: they opened another conversation, picked
// other files, or wrote something that calls other agents. With the same words,
// the agents changed by what someone else did.
const isTheirs = (last: Held, field: Field, now: FilesOffer): boolean =>
  last.field.draft !== field.draft ||
  last.now.items !== now.items ||
  (last.now.to !== now.to && last.field.text !== field.text);

export function useFilesChoice(
  field: Field,
  offered: boolean,
  now: FilesOffer
) {
  const [last, setLast] = useState<Held>({
    chosen: false,
    cleared: false,
    field,
    now,
    offered,
  });
  let held = last;
  // A choice to lose, or one that went and was said.
  const live = last.chosen || last.cleared;
  // Before anything of this render is shown.
  if (
    last.field.draft !== field.draft ||
    last.offered !== offered ||
    !stands(last.now, now)
  ) {
    held = {
      chosen: false,
      cleared: live && !isTheirs(last, field, now),
      field,
      now,
      offered,
    };
    setLast(held);
  } else if (live && last.field.text !== field.text) {
    // Other words for the same agents: what comes next is compared with them.
    // Only then, since each key draws the field twice for it.
    held = { ...last, field };
    setLast(held);
  }
  return {
    choose: (chosen: boolean): void => {
      setLast({ ...held, chosen, cleared: false });
    },
    chosen: held.chosen,
    cleared: held.cleared,
    // The server said no to what was sent with this choice. One made since then
    // for something else stays.
    refused: (sent: FilesOffer): void => {
      setLast((current) =>
        stands(current.now, sent) ? { ...current, chosen: false } : current
      );
    },
  };
}
