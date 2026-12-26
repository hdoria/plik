// What a person marks in "Who gets into <folder>", in Leve (components/leve/team/FolderAccess.tsx) and in Completo
// (components/docs/DocAccess.tsx). The sheet keeps only their marks, over what the folder says now: what someone else
// changes while it is open shows there, and saving sends nothing of theirs.
import { useState } from "react";

import type { FolderAccess } from "../../shared/docs";
import { sameAccess } from "../../shared/folder-change";
import { pickAccess } from "./components/leve/team/shared-data";
import type { AccessPick } from "./components/leve/team/shared-data";

interface Mark {
  pick: AccessPick;
  // It gave its row no more and no less than it already had, through a row that holds for many.
  same: boolean;
}

// The rows that hold for many, by the rows they hold for.
const OVER: Record<AccessPick["row"], AccessPick["row"][]> = {
  agent: ["allAgents", "area"],
  allAgents: [],
  area: ["allAgents"],
  everyone: [],
  person: ["everyone"],
};

const rowOf = (pick: AccessPick): string =>
  "id" in pick ? `${pick.row} ${pick.id}` : pick.row;

// Someone marked with what they already had keeps it only when this same person closes the row it came from. When someone
// else closes that row, they go with it.
const counts = ({ pick, same }: Mark, marks: Mark[]): boolean =>
  !same || marks.some((m) => OVER[pick.row].includes(m.pick.row));

export interface FolderMarks {
  clear: () => void;
  // The folder with the marks on it.
  draft: FolderAccess;
  // `had`: what someone's row had without any mark, everything counted.
  mark: (pick: AccessPick, had?: number) => void;
}

export const useFolderMarks = (from: FolderAccess): FolderMarks => {
  const [marks, setMarks] = useState<Mark[]>([]);
  let draft = from;
  for (const m of marks.filter((one) => counts(one, marks))) {
    draft = pickAccess(draft, m.pick);
  }
  return {
    clear: () => {
      setMarks([]);
    },
    draft,
    mark: (pick, had) => {
      const rest = marks.filter((m) => rowOf(m.pick) !== rowOf(pick));
      // Back to what the folder says for this row, there is nothing to save of it.
      const back = sameAccess(pickAccess(from, pick), from);
      setMarks(back ? rest : [...rest, { pick, same: pick.step === had }]);
    },
  };
};
