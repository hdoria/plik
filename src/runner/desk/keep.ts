// Writes the person's files as a package (package.ts): node keep.ts <most>.
// First a line with its size, and then all of it. Nothing of the desktop's user
// runs meanwhile. Ends with TOO_BIG when it would be longer than `most`, or
// wouldn't fit in that folder when it comes back.
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { lineOf } from "../protocol.ts";
import { become } from "./become.ts";
import { TOO_BIG } from "./keeping.ts";
import { packed } from "./package.ts";
import { FILES, USER } from "./programs.ts";

become(USER);
const all = packed(Buffer.from(FILES), Number(process.argv[2]));
if (all === undefined) {
  process.exitCode = TOO_BIG;
} else {
  process.stdout.write(lineOf({ size: all.size }));
  await pipeline(Readable.from(all.parts()), process.stdout);
}
