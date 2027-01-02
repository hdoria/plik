import { randomUUID } from "node:crypto";

import { L } from "../../shared/lang";
import { RECEIPT_RETENTION_MS } from "./message-receipts";
import { Refusal } from "./refusal";

// Issued before the first send. The timestamp is part of the receipt key:
// changing it starts a different request. It never grants access.
export const beginFormSave = (now: number): string =>
  `form1:${now}:${randomUUID()}`;

const FORM_ID =
  /^form1:(?<issued>\d{13}):[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u;

export function checkFormSave(clientId: string, now: number): void {
  if (!clientId.startsWith("form1:")) {
    return;
  }
  const issued = Number(FORM_ID.exec(clientId)?.groups?.issued);
  if (
    !Number.isSafeInteger(issued) ||
    issued > now ||
    now - issued >= RECEIPT_RETENTION_MS
  ) {
    throw new Refusal(L("core.madeOnce.formExpired"), "form-expired");
  }
}
