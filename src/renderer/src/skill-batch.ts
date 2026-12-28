import { L } from "../../shared/lang";
import { batchContent } from "../../shared/skill-import";
import type {
  SkillBatch,
  SkillOutcome,
  SkillUpload,
} from "../../shared/skill-import";
import { digestOf } from "./digest";
import { callWithTimeout } from "./rpc";
import { RpcRejection } from "./rpc-errors";

export function importNote(result: SkillOutcome, name: string): string {
  switch (result) {
    case "imported": {
      return L("ui.skills.batch.imported");
    }
    case "invalid": {
      return L("ui.skills.batch.invalid");
    }
    case "duplicate": {
      return L("ui.skills.batch.duplicate", { name });
    }
    case "name": {
      return L("ui.skills.batch.name");
    }
    case "description": {
      return L("ui.skills.batch.description");
    }
    case "body": {
      return L("ui.skills.batch.body");
    }
    default: {
      return L("shared.skills.markdownOnly");
    }
  }
}

const valid = new Set<unknown>([
  "imported",
  "duplicate",
  "invalid",
  "name",
  "description",
  "body",
]);

async function ask(batch: SkillBatch): Promise<SkillOutcome[] | null> {
  const response: unknown = await callWithTimeout(
    30_000,
    "importSkills",
    batch
  );
  if (batch.check && response === null) {
    return null;
  }
  if (
    !Array.isArray(response) ||
    response.length !== batch.files.length ||
    !response.every((item: unknown): item is SkillOutcome => valid.has(item))
  ) {
    throw new Error("Invalid skill import result");
  }
  return response;
}

type Answer = { results: SkillOutcome[] } | { error: string };

// Only digests and ids survive closing the review. Reopening it and asking for
// the same files first looks for a receipt, even if the library has changed.
export async function sendBatch(
  files: SkillUpload[],
  agents: string[],
  pending: Map<string, string>,
  current: () => boolean
): Promise<Answer> {
  const unknown = { error: L("ui.skills.batch.unknown") };
  const key = await digestOf(batchContent(files, agents));
  const previous = pending.get(key);
  const batch = {
    files,
    agents,
    clientId: previous ?? crypto.randomUUID(),
    check: false,
  };
  const lookup = async () => await ask({ ...batch, check: true });
  if (previous !== undefined && current()) {
    const results = await lookup().catch(() => false as const);
    if (results === false) {
      return unknown;
    }
    if (results) {
      pending.delete(key);
      return { results };
    }
  }
  if (!current()) {
    return unknown;
  }
  pending.set(key, batch.clientId);
  let results: SkillOutcome[] | null;
  try {
    results = await ask(batch);
  } catch (error) {
    if (error instanceof RpcRejection) {
      pending.delete(key);
      return { error: error.message };
    }
    results = current() ? await lookup().catch(() => null) : null;
  }
  if (!results) {
    return unknown;
  }
  pending.delete(key);
  return { results };
}
