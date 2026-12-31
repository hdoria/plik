import { useLayoutEffect } from "react";
import type { ReactNode } from "react";

import type { DocsTree } from "../../../../shared/docs";
import { useDocs, useSavedArtifacts } from "./useDocs";

// The files that are kept in Documents, read once for the whole board. The board has them, and not each card: a line
// that came into a card by itself would take down what the person is on (use-still-board.ts).
export interface KeptFiles {
  saved: ReturnType<typeof useSavedArtifacts>;
  tree: DocsTree;
}
type OnKept = (kept: KeptFiles | undefined) => void;

const Tree = ({
  onKept,
  saved,
}: {
  onKept: OnKept;
  saved: KeptFiles["saved"];
}): ReactNode => {
  const { tree } = useDocs();
  useLayoutEffect(() => {
    onKept(tree ? { saved, tree } : undefined);
  }, [onKept, saved, tree]);
  return null;
};

export const BoardDocs = ({
  files,
  onKept,
}: {
  files: string[];
  onKept: OnKept;
}): ReactNode => {
  const saved = useSavedArtifacts();
  const isKept = files.some((id) => saved[id] !== undefined);
  useLayoutEffect(() => {
    if (!isKept) {
      onKept(undefined);
    }
  }, [isKept, onKept]);
  return isKept ? <Tree onKept={onKept} saved={saved} /> : null;
};
