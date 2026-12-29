import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";

import { Pool } from "pg";
import { expect, test, vi } from "vitest";

import { AgentReplies } from "../src/core/postgres/agent-replies";
import { PostgresChat } from "../src/core/postgres/chat";
import { RevocationLog } from "../src/core/postgres/revocations";

// Like the registry tests, keep file flushes and skip the directory flush
// that Windows refuses. The queue test only needs a temporary registry.
vi.mock(import("node:fs"), async (original) => {
  const fs = await original();
  if (process.platform !== "win32") {
    return fs;
  }
  return {
    ...fs,
    fsyncSync(fd: number) {
      if (!fs.fstatSync(fd).isDirectory()) {
        fs.fsyncSync(fd);
      }
    },
  };
});

const gate = () => {
  let open!: () => void;
  // oxlint-disable-next-line promise/avoid-new -- a call waits for the test to let it finish
  const until = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, until };
};

interface Reply {
  id: string;
  picked: null;
}

test("checks for the new reply when the last place's empty claim returns", async () => {
  const checking = gate();
  const emptyAnswer = gate();
  const working = gate();
  const began: string[] = [];
  const pool = new Pool();
  let claims = 0;
  let fourthIsQueued = false;
  const claim = async () => {
    claims += 1;
    const number = claims;
    if (number === 4) {
      checking.open();
      await emptyAnswer.until;
      return { rows: [] };
    }
    if (number < 4 || (number === 5 && fourthIsQueued)) {
      return { rows: [{ id: `reply-${number}`, picked: null }] };
    }
    return { rows: [] };
  };
  Object.defineProperty(pool, "query", { value: claim });
  const worker = new AgentReplies(pool, { limits: { running: 4 } });
  const dir = await mkdtemp(path.join(tmpdir(), "reply-claim-"));
  const revocations = RevocationLog.create(dir, {
    id: "reply-claim",
    keyFingerprint: "0".repeat(64),
    name: "Reply claim",
  });
  worker.attach(new PostgresChat(pool, { revocations }));
  // Keep the claimed jobs busy without relying on a provider.
  const run = async ({ id }: Reply): Promise<void> => {
    began.push(id);
    await working.until;
  };
  Object.defineProperty(worker, "run", { value: run });
  try {
    worker.approved();
    await checking.until;
    expect(began).toStrictEqual(["reply-1", "reply-2", "reply-3"]);
    fourthIsQueued = true;
    worker.approved();
    emptyAnswer.open();
    await setImmediate();
    expect(began).toStrictEqual(["reply-1", "reply-2", "reply-3", "reply-5"]);
  } finally {
    emptyAnswer.open();
    working.open();
    await worker.stop();
    await pool.end();
    await rm(dir, { force: true, recursive: true });
  }
});
