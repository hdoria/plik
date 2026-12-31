// Puts back what was kept of the person's files: node bring.ts <size>, with the
// package to read. Before anything runs on the desktop, and into a folder that
// isn't there yet. What may stay in it is looked at before anybody gets the
// desktop (tidy.ts). Ends with NO_ROOM when the files don't fit.
import { mkdirSync } from "node:fs";

import { isRecord } from "../protocol.ts";
import { become } from "./become.ts";
import { NO_ROOM } from "./keeping.ts";
import { unpack } from "./package.ts";
import { FILES, USER } from "./programs.ts";

become(USER);
const files = Buffer.from(FILES);
mkdirSync(files, 0o700);
try {
  await unpack(process.stdin, Number(process.argv[2]), files);
} catch (error) {
  process.exitCode = isRecord(error) && error.code === "ENOSPC" ? NO_ROOM : 1;
}
