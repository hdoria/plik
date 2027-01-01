// One server, no persistence. Only a cursor and a digest of where it belongs
// survive a published reply. The model opts in, never an ordinary fresh query.
import { createHash } from "node:crypto";

import { argumentsOf, SERVICE_LIMITS } from "../../shared/agent-service-tools";
import type { ServiceArguments } from "../../shared/agent-service-tools";
import { isRecord } from "../ai/service";
import type { RemoteTool } from "../remote-mcp/session";
import type { Asked } from "./agent-access";
import type { Service } from "./connector-use";

const RESUME = "popos:continue";
const LIFETIME = 30 * 60_000;
const CAPACITY = 256;

interface Position {
  cursor: string | null;
  until: number;
}

export interface Progress {
  key: string;
  before: Position | undefined;
  next: string | null;
}

// Sort object keys without changing arrays, including arrays of pairs.
const canonical = (_key: string, value: unknown): unknown =>
  isRecord(value)
    ? Object.fromEntries(
        Object.keys(value)
          .toSorted()
          .map((key) => [key, value[key]])
      )
    : value;

export const scopeOf = (
  a: Asked,
  s: Service,
  thread: string | null
): string | undefined =>
  a.routine === undefined
    ? JSON.stringify([
        a.person.id,
        a.agent.id,
        a.conversation.id,
        thread,
        a.joinedAfter,
        s.row.id,
        s.row.signedInAt,
        s.grantedAt,
        s.level,
      ])
    : undefined;

interface Reading {
  args: ServiceArguments;
  // Only the complete, cleaned text the model actually receives.
  progress?: (text: string) => Progress | undefined;
}

function cursorIn(text: string): string | null | undefined {
  try {
    const body: unknown = JSON.parse(text);
    if (isRecord(body)) {
      const next = body.nextCursor;
      if (next === null || next === undefined) {
        return null;
      }
      if (
        typeof next === "string" &&
        next !== RESUME &&
        next.length > 0 &&
        !next.includes("[removed]")
      ) {
        return next;
      }
    }
  } catch {
    // Tools can also return plain text.
  }
  return undefined;
}

export class ConnectorPages {
  private readonly positions = new Map<string, Position>();

  // Never forward a request to continue when the cursor has gone missing.
  prepare(
    scope: string | undefined,
    tool: Omit<RemoteTool, "audience" | "screen">,
    args: ServiceArguments
  ): Reading | undefined {
    const { cursor, ...filters } = args;
    const resume = cursor === RESUME;
    const { properties } = tool.inputSchema;
    if (
      scope === undefined ||
      !isRecord(properties) ||
      !Object.hasOwn(properties, "cursor")
    ) {
      return resume ? undefined : { args };
    }
    const key = createHash("sha256")
      .update(JSON.stringify([scope, tool, filters], canonical))
      .digest("base64url");
    const before = this.positions.get(key);
    const page = resume ? before?.cursor : cursor;
    if (
      resume &&
      (!before || before.cursor === null || before.until <= Date.now())
    ) {
      return undefined;
    }
    const sent = resume
      ? argumentsOf({ ...filters, cursor: page }, SERVICE_LIMITS.read)
      : args;
    if (!sent) {
      return undefined;
    }
    return {
      args: sent,
      progress: (text): Progress | undefined => {
        const next = cursorIn(text);
        if (
          next === undefined ||
          next === page ||
          (next !== null &&
            !argumentsOf({ ...filters, cursor: next }, SERVICE_LIMITS.read))
        ) {
          return undefined;
        }
        return { before, key, next };
      },
    };
  }

  // A stopped, failed or superseded answer never advances the next one.
  published(uses: readonly { progress?: Progress }[]): void {
    const latest = new Map<string, Progress>();
    for (const { progress } of uses) {
      if (progress) {
        latest.set(progress.key, progress);
      }
    }
    for (const { key, before, next } of latest.values()) {
      if (this.positions.get(key) !== before) {
        continue;
      }
      this.positions.delete(key);
      // Keep an end marker so a slower reply cannot reopen the last page.
      this.positions.set(key, { cursor: next, until: Date.now() + LIFETIME });
    }
    for (const [key, pos] of this.positions) {
      if (this.positions.size <= CAPACITY && pos.until > Date.now()) {
        break;
      }
      this.positions.delete(key);
    }
  }
}
