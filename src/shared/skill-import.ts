import { L } from "./lang";
import type { Params } from "./rpc";
import { MAX_SERVER_SKILL_BYTES } from "./skills";

export const SKILL_BATCH_COUNT = 64;
export const SKILL_BATCH_BYTES = 4 * 1024 * 1024;

export interface SkillUpload {
  name: string;
  data: string;
}

export type SkillBatch = Params<"importSkills">;

export type SkillOutcome =
  | "imported"
  | "duplicate"
  | "invalid"
  | "name"
  | "description"
  | "body";
interface Recipe {
  name: string;
  description: string;
  body: string;
}
export type Inspection =
  | { recipe: Recipe }
  | { error: Exclude<SkillOutcome, "imported"> };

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

export const skillName = (s: string): string =>
  s
    .normalize("NFD")
    .replaceAll(/[\u0300-\u036F]/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 40);

// name and description from the YAML frontmatter, including "description: |" blocks.
export function frontmatter(text: string): {
  name?: string;
  description?: string;
  body: string;
} {
  const m = /^---\r?\n(?<header>[\s\S]*?)\r?\n---\r?\n?/u.exec(text);
  if (!m?.groups) {
    return { body: text };
  }
  const lines = (m.groups.header ?? "").split(/\r?\n/u);
  const field = (key: string): string | undefined => {
    const i = lines.findIndex((l) => l.startsWith(`${key}:`));
    if (i === -1) {
      return undefined;
    }
    const inline = (lines[i] ?? "").slice(key.length + 1).trim();
    if (inline && !/^[|>][-+]?$/u.test(inline)) {
      return inline.replace(
        /^(?<quote>["'])(?<words>.*)\k<quote>$/u,
        "$<words>"
      );
    }
    const block: string[] = [];
    for (const l of lines.slice(i + 1)) {
      if (/^\S/u.test(l)) {
        break;
      }
      block.push(l.trim());
    }
    return block.join(" ").trim() || undefined;
  };
  return {
    name: field("name"),
    description: field("description"),
    body: text.slice(m[0].length),
  };
}

export function isUpload(value: unknown): value is SkillUpload {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "data" in value &&
    typeof value.data === "string"
  );
}

// Only the two bounded fields identify a file. Ignore JSON key order and
// never traverse unrelated properties supplied by a caller. File order
// determines who wins a repeated name, agent order changes no permissions.
export function batchContent(files: unknown[], agents: string[]): string {
  const contents = files.map((file) =>
    isUpload(file) ? [file.name, file.data] : null
  );
  return JSON.stringify([contents, [...new Set(agents)].toSorted()]);
}

// Count even an invalid file against the budget. Check the canonical encoding before trusting the bytes.
export function uploadSize(data: string): number {
  const padding = data.endsWith("==") ? 2 : Number(data.endsWith("="));
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

export function decodeSkill({ name, data }: SkillUpload): string | undefined {
  if (
    name !== "SKILL.md" ||
    !data ||
    uploadSize(data) > MAX_SERVER_SKILL_BYTES
  ) {
    return undefined;
  }
  try {
    const raw = atob(data);
    if (btoa(raw) !== data) {
      return undefined;
    }
    const bytes = Uint8Array.from(raw, (char) => char.codePointAt(0) ?? 0);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

export function inspectSkill(file: unknown): Inspection {
  const text = isUpload(file) ? decodeSkill(file) : undefined;
  if (text === undefined || !text) {
    return { error: "invalid" };
  }
  const fields = frontmatter(text);
  const name = skillName(fields.name ?? "");
  const description = fields.description?.trim();
  const body = fields.body.trim();
  if (!name) {
    return { error: "name" };
  }
  if (description === undefined || !description) {
    return { error: "description" };
  }
  if (!body) {
    return { error: "body" };
  }
  return { recipe: { name, description, body } };
}
