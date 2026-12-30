import { L } from "../../shared/lang";
import { batchContent } from "../../shared/skill-import";
import type {
  SkillBatch,
  SkillOutcome,
  SkillUpload,
} from "../../shared/skill-import";
import { digestOf } from "./digest";
import { callWithTimeout } from "./rpc";
import { FailedError, RpcRejection } from "./rpc-errors";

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
  // The receipt check also sends the payload. Allow time for its base64
  // representation at 64 kB/s on top of the normal response deadline.
  const bytes = batch.files.reduce((n, file) => n + file.data.length, 0);
  const response: unknown = await callWithTimeout(
    Math.min(120_000, 30_000 + Math.ceil(bytes / 64)),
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

export type PendingSkillImports = Map<
  string,
  { clientId: string; fileDigests: string[] }
>;

export const skillUploadDigest = async (file: SkillUpload): Promise<string> =>
  await digestOf(batchContent([file], []));

type Answer =
  | { results: SkillOutcome[] }
  | { error: string; uncertain: boolean };

// Only digests and ids survive closing the review. Reopening it and asking for
// the same files first looks for a receipt, even if the library has changed.
export async function sendBatch(
  files: SkillUpload[],
  agents: string[],
  pending: PendingSkillImports,
  current: () => boolean
): Promise<Answer> {
  const unknown = { error: L("ui.skills.batch.unknown"), uncertain: true };
  const [key, fileDigests] = await Promise.all([
    digestOf(batchContent(files, agents)),
    Promise.all(files.map(skillUploadDigest)),
  ]);
  const previous = pending.get(key);
  if (
    previous === undefined &&
    [...pending.values()].some((entry) =>
      entry.fileDigests.some((digest) => fileDigests.includes(digest))
    )
  ) {
    return unknown;
  }
  const batch = {
    files,
    agents,
    clientId: previous?.clientId ?? crypto.randomUUID(),
    check: false,
  };
  const lookup = async () => await ask({ ...batch, check: true });
  if (previous !== undefined && current()) {
    const results = await lookup().catch(() => false as const);
    if (results === false) {
      return unknown;
    }
    if (results) {
      if (current()) {
        pending.delete(key);
      }
      return { results };
    }
  }
  if (!current()) {
    return unknown;
  }
  pending.set(key, { clientId: batch.clientId, fileDigests });
  let results: SkillOutcome[] | null;
  try {
    results = await ask(batch);
  } catch (error) {
    if (error instanceof RpcRejection && !(error instanceof FailedError)) {
      pending.delete(key);
      return { error: error.message, uncertain: false };
    }
    results = current() ? await lookup().catch(() => null) : null;
  }
  if (!results) {
    return unknown;
  }
  if (current()) {
    pending.delete(key);
  }
  return { results };
}
