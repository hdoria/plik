import { L } from "./lang";
import type { FunctionTool, ToolCall } from "./tool-approvals";

export interface ReplyResult {
  status: "checked" | "unchecked" | "stopped";
  needs?: string;
  unchecked?: string;
  link?: string;
  image?: string;
  imageBefore?: string;
  run?: number;
  passed?: boolean;
}

export const DELIVERY = "deliver_result";

const string = { type: "string" };
const fields = {
  title: string,
  state: { enum: ["done", "stopped"], type: "string" },
  needs: string,
  link: string,
  proof: {
    type: "object",
    additionalProperties: false,
    properties: {
      ran: string,
      image: string,
      image_before: string,
      not_checked: string,
    },
    required: ["ran", "image", "image_before", "not_checked"],
  },
};

export const deliveryTool = (): FunctionTool => ({
  name: DELIVERY,
  type: "function",
  strict: true,
  description: L("shared.replyResult.deliver"),
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: fields,
    required: Object.keys(fields),
  },
});

export function resultAddress(value: string): string | undefined {
  if (
    value.length > 500 ||
    !/^https?:\/\/[^/\s\\][^\s\\]*$/iu.test(value) ||
    /\p{Cc}/u.test(value) ||
    !URL.canParse(value)
  ) {
    return undefined;
  }
  const url = new URL(value);
  return url.username || url.password || url.href.length > 500
    ? undefined
    : url.href;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const words = (v: unknown, max = 200): v is string =>
  typeof v === "string" && v.length <= max && !/[\p{Cc}\p{Cs}]/u.test(v);

interface Seen {
  check?: { id: string; run: number; passed: boolean } | undefined;
  images: readonly { id: string; current: boolean }[];
}

function readCall(call: ToolCall | undefined) {
  if (call?.name !== DELIVERY) {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(call.arguments);
  } catch {
    return null;
  }
  if (!object(raw) || Object.keys(raw).some((k) => !Object.hasOwn(fields, k))) {
    return null;
  }
  const { title, state, proof = {}, needs = "", link = "" } = raw;
  if (
    !words(title, 1000) ||
    !title.trim() ||
    !(state === "done" || state === "stopped") ||
    !words(needs) ||
    !words(link, 500)
  ) {
    return null;
  }
  const address = resultAddress(link);
  if (link && address === undefined) {
    return null;
  }
  return { title: title.trim(), state, proof, needs: needs.trim(), address };
}

function evidence(proof: unknown, seen: Seen) {
  if (
    !object(proof) ||
    Object.keys(proof).some((k) => !Object.hasOwn(fields.proof.properties, k))
  ) {
    return null;
  }
  const {
    ran = "",
    image = "",
    image_before: before = "",
    not_checked: reason = "",
  } = proof;
  if (!words(ran) || !words(image) || !words(before) || !words(reason)) {
    return null;
  }
  const after = seen.images.findIndex((i) => i.id === image && i.current);
  const earlier = seen.images.findIndex((i) => i.id === before);
  if (
    (ran && ran !== seen.check?.id) ||
    (image && after === -1) ||
    (before && (earlier === -1 || earlier >= after))
  ) {
    return null;
  }
  return {
    image,
    before,
    reason: reason.trim(),
    check: ran ? seen.check : undefined,
  };
}

export function delivery(
  calls: readonly ToolCall[],
  seen: Seen
): { text: string; result: ReplyResult } | undefined {
  const data = calls.length === 1 ? readCall(calls[0]) : undefined;
  if (!data) {
    return undefined;
  }
  const { state, needs, address, title } = data;
  const found = evidence(data.proof, seen);
  if (!found) {
    return undefined;
  }
  const { check, image, before, reason } = found;
  if (state === "stopped" ? !needs : !(image || check || reason)) {
    return undefined;
  }
  const done =
    reason !== "" || check?.passed === false ? "unchecked" : "checked";
  const result: ReplyResult = {
    status: state === "stopped" ? "stopped" : done,
    ...(needs ? { needs } : {}),
    ...(reason ? { unchecked: reason } : {}),
    ...(address === undefined ? {} : { link: address }),
    ...(image ? { image } : {}),
    ...(before ? { imageBefore: before } : {}),
    ...(check ? { run: check.run, passed: check.passed } : {}),
  };
  return { text: title, result };
}

function validStatus({
  status,
  needs,
  unchecked,
  run,
  passed,
  image,
  imageBefore,
}: ReplyResult) {
  if (
    imageBefore !== undefined &&
    (image === undefined || image === "" || imageBefore === image)
  ) {
    return false;
  }
  if (run !== undefined && (!Number.isSafeInteger(run) || run < 1)) {
    return false;
  }
  if (status === "stopped") {
    return needs !== undefined && needs.trim() !== "";
  }
  return (
    status === "unchecked" ||
    (unchecked === undefined &&
      passed !== false &&
      (passed === true || (image !== undefined && image !== "")))
  );
}

// Stored JSON is data too. Rebuild only what the clients can display.
export function savedResult(raw: unknown): ReplyResult | undefined {
  if (!object(raw)) {
    return undefined;
  }
  const { status, link, run, passed } = raw;
  if (
    !(status === "checked" || status === "unchecked" || status === "stopped") ||
    (link !== undefined && (!words(link, 500) || resultAddress(link) !== link))
  ) {
    return undefined;
  }
  const result: ReplyResult = { status };
  for (const key of ["needs", "unchecked", "image", "imageBefore"] as const) {
    const v = raw[key];
    if (v !== undefined) {
      if (!words(v)) {
        return undefined;
      }
      result[key] = v;
    }
  }
  if (link !== undefined) {
    result.link = link;
  }
  if (run !== undefined || passed !== undefined) {
    if (typeof run !== "number" || typeof passed !== "boolean") {
      return undefined;
    }
    result.run = run;
    result.passed = passed;
  }
  return validStatus(result) ? result : undefined;
}
