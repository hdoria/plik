import { describe, expect, it } from "vitest";

import {
  beginFormSave,
  checkFormSave,
} from "../src/core/postgres/form-save-window";
import { RECEIPT_RETENTION_MS } from "../src/core/postgres/message-receipts";

const start = 1_800_000_000_000;
const end = start + RECEIPT_RETENTION_MS;

describe("a form creation's retry window", () => {
  it("issues distinct IDs and accepts the same request until its original deadline", () => {
    const id = beginFormSave(start);
    expect(id).toMatch(/^form1:1800000000000:[\da-f-]{36}$/u);
    expect(beginFormSave(start)).not.toBe(id);
    expect(() => {
      checkFormSave(id, start);
    }).not.toThrow();
    expect(() => {
      checkFormSave(id, end - 1);
    }).not.toThrow();
    expect(() => {
      checkFormSave(id, end);
    }).toThrow(expect.objectContaining({ code: "form-expired" }));
    expect(() => {
      checkFormSave(id, end + 1);
    }).toThrow(expect.objectContaining({ code: "form-expired" }));
  });

  it("rejects malformed and future timestamps without changing legacy requests", () => {
    expect(() => {
      checkFormSave("old-id", end);
    }).not.toThrow();
    expect(() => {
      checkFormSave("form1:bad", start);
    }).toThrow(expect.objectContaining({ code: "form-expired" }));
    expect(() => {
      checkFormSave(beginFormSave(start + 1), start);
    }).toThrow(expect.objectContaining({ code: "form-expired" }));
  });
});
