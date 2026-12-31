// The thread an embedded database runs in (engine.ts starts it). It imports nothing of the project, so Node runs this
// file as it is in the tests, and the build makes one file of it.
import { closeSync, fsyncSync, openSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

import { PGlite, protocol } from "@electric-sql/pglite";
import { NodeFS } from "@electric-sql/pglite/nodefs";

// One thing at a time: `raw` is what a connection wrote, `sql` the upkeep's own.
export type Ask =
  | { kind: "raw"; bytes: Uint8Array }
  | { kind: "sql"; sql: string }
  | { kind: "close" };
export type Answer =
  | { kind: "raw"; bytes: Uint8Array }
  | { kind: "sql"; rows: Record<string, unknown>[] }
  | { kind: "ready" | "closed" }
  | { kind: "refused"; code: string; message: string }
  | { kind: "failed"; message: string };
export interface ThreadData {
  folder: string;
  sync: boolean;
}

interface OpenFile {
  nfd?: number;
  node: unknown;
}
interface Files {
  realPath: (node: unknown) => string;
  stream_ops: { fsync?: (file: OpenFile) => number };
}

// Some systems don't sync a folder. Files always are.
const NOT_A_FOLDERS = new Set(["EACCES", "EINVAL", "EISDIR", "EPERM"]);

function syncFolder(at: string): void {
  try {
    const fd = openSync(at, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (!NOT_A_FOLDERS.has(code)) {
      throw error;
    }
  }
}

type Emscripten = Awaited<ReturnType<NodeFS["init"]>>["emscriptenOpts"];
type BeforeRun = NonNullable<Emscripten["preRun"]>[number];

// What the disk refused. PGlite tells nobody of what is thrown under a query.
let refused: Error | undefined;

// PGlite answers PostgreSQL's "is it on the disk?" without asking the disk.
const askTheDisk: BeforeRun = (engine: { NODEFS?: Files }) => {
  const files = engine.NODEFS;
  if (files === undefined) {
    throw new Error("PGlite has no files of the system to sync");
  }
  files.stream_ops.fsync = (file) => {
    try {
      if (file.nfd === undefined) {
        syncFolder(files.realPath(file.node));
      } else {
        fsyncSync(file.nfd);
      }
    } catch (error) {
      refused = error instanceof Error ? error : new Error(String(error));
      throw error;
    }
    return 0;
  };
};

class SyncedFiles extends NodeFS {
  override async init(
    ...given: Parameters<NodeFS["init"]>
  ): ReturnType<NodeFS["init"]> {
    const { emscriptenOpts } = await super.init(...given);
    const preRun = [...(emscriptenOpts.preRun ?? []), askTheDisk];
    return { emscriptenOpts: { ...emscriptenOpts, preRun } };
  }
}

const isData = (given: unknown): given is ThreadData =>
  typeof given === "object" && given !== null && "folder" in given;
if (!isData(workerData)) {
  throw new Error("this thread was given no folder");
}
const { folder, sync } = workerData;
const port = parentPort;
if (port === null) {
  throw new Error("this file is a thread's");
}
const say = (answer: Answer): void => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread has no origin
  port.postMessage(answer);
};

const db = await PGlite.create({
  fs: sync ? new SyncedFiles(folder) : new NodeFS(folder),
  startParams: [
    // -F is "don't wait for the disk".
    ...PGlite.defaultStartParams.filter((p) => !(sync && p === "-F")),
    "-c",
    "wal_sync_method=fsync",
  ],
});

async function answerTo(asked: Ask): Promise<Answer> {
  if (asked.kind === "raw") {
    return { bytes: await db.execProtocolRaw(asked.bytes), kind: "raw" };
  }
  if (asked.kind === "sql") {
    try {
      const said = await db.exec(asked.sql);
      return { kind: "sql", rows: said.at(-1)?.rows ?? [] };
    } catch (error) {
      if (!(error instanceof protocol.messages.DatabaseError)) {
        throw error;
      }
      const { code = "", message } = error;
      return { code, kind: "refused", message };
    }
  }
  await db.close();
  return { kind: "closed" };
}

async function take(asked: Ask): Promise<void> {
  try {
    const answer = await answerTo(asked);
    if (refused !== undefined) {
      // As in PostgreSQL, nobody trusts what is in memory after it. The next start reads what is on the disk.
      throw refused;
    }
    say(answer);
  } catch (error) {
    say({
      kind: "failed",
      message:
        error instanceof Error ? error.message : "the embedded database failed",
    });
  }
}

port.on("message", (asked: Ask) => {
  void take(asked);
});
say({ kind: "ready" });
