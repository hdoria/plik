// A folder made to say exactly this for who gets in, as a sheet asks it: row by row, over what the folder says now.
import { effectiveAccess } from "../../src/shared/doc-access";
import type { DocFolder, FolderAccess } from "../../src/shared/docs";
import { changeBetween } from "../../src/shared/folder-change";
import type { FolderAccessChange } from "../../src/shared/folder-change";

// `wanted` null: it follows the folder above.
export const changeTo = (
  folders: DocFolder[],
  id: string,
  wanted: FolderAccess | null
): FolderAccessChange =>
  wanted === null
    ? { follows: true }
    : {
        ...changeBetween(effectiveAccess(folders, id).access, wanted),
        follows: false,
      };
