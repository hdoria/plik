// Says what is in the person's folder: names, sizes and days, and nothing of what
// is in a file. The box's own program can't enter it, so this starts as root and
// becomes the desktop's user.
import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";

import { become } from "./become.ts";
import { FOLDER_LIMITS } from "./files-said.ts";
import type { FolderSaid } from "./files-said.ts";
import { isFileName } from "./opens.ts";
import { FILES, USER } from "./programs.ts";

become(USER);

// Check each part: lstat on just the file would follow a linked directory.
const hasFile = (file: unknown): boolean => {
  if (!isFileName(file)) {
    return false;
  }
  let at = FILES;
  const parts = file.split("/");
  for (const [index, part] of parts.entries()) {
    at = path.join(at, part);
    const found = lstatSync(at, { throwIfNoEntry: false });
    if (index === parts.length - 1) {
      return found?.isFile() === true;
    }
    if (found?.isDirectory() !== true) {
      return false;
    }
  }
  return false;
};

function list(): FolderSaid {
  const said: FolderSaid = { files: [], whole: true };

  let letters: number = FOLDER_LIMITS.letters;
  // The nearest first, so that what is left out is what is deep.
  const folders = [{ deep: 0, name: "" }];
  for (const { deep, name } of folders) {
    let names: string[] = [];
    try {
      names = readdirSync(path.join(FILES, name)).toSorted();
    } catch {
      said.whole = false;
    }
    for (const one of names) {
      const file = path.posix.join(name, one);
      const it = lstatSync(path.join(FILES, file), { throwIfNoEntry: false });
      const isFolder = it?.isDirectory() === true;
      if (it !== undefined && isFileName(file) && (isFolder || it.isFile())) {
        letters -= file.length;
        if (said.files.length === FOLDER_LIMITS.files || letters < 0) {
          said.whole = false;
          break;
        }
        said.files.push({
          changed: Math.floor(it.mtimeMs),
          isFolder,
          name: file,
          size: isFolder ? 0 : it.size,
        });
        if (isFolder && deep < FOLDER_LIMITS.deep) {
          folders.push({ deep: deep + 1, name: file });
        } else if (isFolder) {
          said.whole = false;
        }
      }
    }
  }
  return said;
}

const file = process.argv.at(2);
process.stdout.write(
  JSON.stringify(file === undefined ? list() : hasFile(file))
);
