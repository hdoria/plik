// The version of a file of Documents that a person lets the agents a message
// calls open, with that message alone (docs/postgres-agents.md, "A file of
// Documents"). What a page sends, and what it is offered to choose from. The
// server decides (src/core/postgres/chosen-documents.ts).
import type { DocKind } from "./docs";

export interface DocumentChoice {
  // The version the file was at when it was chosen: another one since, and the
  // person chooses again.
  current: number;
  id: string;
  version: number;
}

export interface DocumentVersionOffer {
  // When it was saved.
  at: number | null;
  n: number;
  size: number;
}

export interface DocumentOffer {
  current: number;
  // Where it is, as the person reads it.
  folder: string;
  id: string;
  kind: DocKind;
  name: string;
  // The folder asks for approval: the one version approved. The newest may still
  // wait for it, and never goes.
  official?: number;
  // Of the person's own, which go only with their leave in a DM.
  personal?: true;
  // The newest first, and never none.
  versions: DocumentVersionOffer[];
}

// What a reply was given, for whoever asked: the name and where the file is now,
// while they see it.
export interface ReplyDocument {
  current: number;
  id: string;
  name: string;
  version: number;
}

// How many files a page is shown at once, and versions of each.
export const DOCUMENT_OFFERS = { files: 30, versions: 20 } as const;
