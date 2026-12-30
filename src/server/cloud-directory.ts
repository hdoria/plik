// Only the configured space receives a lookup, scoped to it. The portal has
// neither database credentials nor the permanent keys returned to devices.
import { createHmac } from "node:crypto";

import type { Role } from "../shared/types";
import { CLOUD_TOKEN, objectOf } from "./cloud-config";
import type { Space } from "./cloud-config";

export interface Membership {
  role: Role;
  stamp: string;
}

export interface CloudDirectory {
  lookup: (space: Space, email: string) => Promise<Membership | undefined>;
  issue: (
    space: Space,
    email: string,
    stamp: string
  ) => Promise<string | undefined>;
}

const unavailable = (): never => {
  throw new Error("Space did not answer");
};

async function readAnswer(res: Response): Promise<Record<string, unknown>> {
  const { body } = res;
  if (!body) {
    return unavailable();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  await body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        size += chunk.byteLength;
        if (size > 2048) {
          unavailable();
        }
        chunks.push(chunk);
      },
    })
  );
  const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  return objectOf(result);
}

export function cloudDirectory(request: typeof fetch = fetch): CloudDirectory {
  async function visit(
    space: Space,
    email: string,
    stamp?: string
  ): Promise<Record<string, unknown> | undefined> {
    const lookup = createHmac("sha256", space.secret)
      .update(`member:${email}`)
      .digest("base64url");
    const response = await request(`${space.origin}/cloud/member`, {
      body: JSON.stringify({ lookup, stamp }),
      headers: {
        authorization: `Bearer ${space.secret}`,
        "content-type": "application/json",
      },
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5500),
    });
    if (response.status === 200) {
      return await readAnswer(response);
    }
    await response.body?.cancel();
    if (response.status === 410 && stamp !== undefined) {
      return undefined;
    }
    return unavailable();
  }
  return {
    async lookup(space, email): Promise<Membership | undefined> {
      const answer = await visit(space, email);
      const member = answer?.member;
      if (member === null) {
        return undefined;
      }
      const { role, stamp } = objectOf(member);
      if (
        (role !== "admin" && role !== "owner" && role !== "member") ||
        typeof stamp !== "string" ||
        !CLOUD_TOKEN.test(stamp)
      ) {
        return unavailable();
      }
      return { role, stamp };
    },
    async issue(space, email, stamp): Promise<string | undefined> {
      const answer = await visit(space, email, stamp);
      if (!answer) {
        return undefined;
      }
      const token = answer.ticket;
      return typeof token === "string" && CLOUD_TOKEN.test(token)
        ? token
        : unavailable();
    },
  };
}
