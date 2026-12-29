// What is in the person's folder, as an agent is told it (folder.ts).
import { isRecord } from "../protocol.ts";
import { isFileName } from "./opens.ts";

export const FOLDER_LIMITS = {
  // Folders inside one another.
  deep: 8,
  files: 500,
  // Letters of all the names together.
  letters: 100_000,
} as const;

export interface FileSaid {
  // Milliseconds since 1970.
  changed: number;
  isFolder: boolean;
  // From that folder on.
  name: string;
  size: number;
}

export interface FolderSaid {
  files: FileSaid[];
  // Whether nothing was left out.
  whole: boolean;
}

const fileOf = (v: unknown): FileSaid | undefined => {
  const { changed, isFolder, name, size } = isRecord(v) ? v : {};
  return Number.isSafeInteger(changed) &&
    typeof isFolder === "boolean" &&
    isFileName(name) &&
    Number.isSafeInteger(size)
    ? { changed: Number(changed), isFolder, name, size: Number(size) }
    : undefined;
};

// Undefined: not one.
export const folderOf = (v: unknown): FolderSaid | undefined => {
  if (
    !isRecord(v) ||
    typeof v.whole !== "boolean" ||
    !Array.isArray(v.files) ||
    v.files.length > FOLDER_LIMITS.files
  ) {
    return undefined;
  }
  const files = v.files.map((one: unknown) => fileOf(one));
  const known = files.filter((one) => one !== undefined);
  return known.length === files.length
    ? { files: known, whole: v.whole }
    : undefined;
};
