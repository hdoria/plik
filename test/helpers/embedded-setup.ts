// Skips what an embedded database can't run, saying why (embedded-exceptions.ts). Only with POSTGRES_EMBEDDED=1.
import path from "node:path";

import { beforeEach } from "vitest";

import { whyNotEmbedded } from "./embedded-exceptions";

const ROOT = path.join(import.meta.dirname, "..", "..");

beforeEach(({ skip, task }) => {
  const file = path
    .relative(ROOT, task.file.filepath)
    .replaceAll(path.sep, "/");
  const why = whyNotEmbedded(file, task.name);
  if (why !== undefined) {
    skip(why);
  }
});
