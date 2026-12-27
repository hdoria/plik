// A field sent as null is the field left out, unless null is an answer there (withoutNulls, src/shared/rpc-shapes.ts):
// every method of the contract, with no server. What it changes in a call is asked of each installation in
// test/null-fields-core.test.ts and test/postgres-null-fields.test.ts.
import { describe, expect, it } from "vitest";

import type { Method } from "../src/shared/rpc";
import { paramsError, SHAPES, withoutNulls } from "../src/shared/rpc-shapes";

// oxlint-disable-next-line no-unsafe-type-assertion -- SHAPES has every method, and only those
const METHODS = Object.keys(SHAPES) as Method[];
const fieldsOf = (method: Method, where: (spec: string) => boolean): string[] =>
  Object.entries(SHAPES[method]).flatMap(([key, spec]) =>
    where(spec) ? [key] : []
  );
const leavable = (spec: string): boolean =>
  spec.endsWith("?") && !spec.includes("|null");
const all = (fields: string[], value: unknown): Record<string, unknown> =>
  Object.fromEntries(fields.map((field) => [field, value]));
const error = (method: Method, params: unknown): string | undefined =>
  paramsError(method, withoutNulls(method, params));

describe("a field sent as null, before a call reaches its handler", () => {
  it("is left out wherever it may be, in every method", () => {
    expect(
      METHODS.flatMap((m) => fieldsOf(m, leavable)).length
    ).toBeGreaterThan(200);
    for (const method of METHODS) {
      const params = all(fieldsOf(method, leavable), null);
      expect({ [method]: withoutNulls(method, params) }).toStrictEqual({
        [method]: {},
      });
    }
  });

  it("stays where null is an answer, and where the field is required", () => {
    const answers = METHODS.filter(
      (m) => fieldsOf(m, (spec) => spec.includes("|null")).length > 0
    );
    expect(answers.length).toBeGreaterThan(10);
    for (const method of METHODS) {
      const params = all(
        fieldsOf(method, (spec) => !leavable(spec)),
        null
      );
      expect({ [method]: withoutNulls(method, params) }).toStrictEqual({
        [method]: params,
      });
    }
    expect(paramsError("renameChannel", { id: null })).toContain("(id)");
    expect(error("renameChannel", { id: null, label: null })).toContain("(id)");
  });

  it("touches nothing else: other values, unknown fields, and what is inside a field", () => {
    const params = {
      id: "c",
      label: "",
      other: null,
      threads: false,
      topic: null,
    };
    expect(withoutNulls("renameChannel", params)).toStrictEqual({
      id: "c",
      label: "",
      other: null,
      threads: false,
    });
    // What came isn't changed under whoever sent it.
    expect(params.topic).toBeNull();
    const patch = { patch: { name: null } };
    expect(withoutNulls("updateSettings", patch)).toBe(patch);
    // Names every object has are no field of a call.
    const odd: unknown = JSON.parse('{"__proto__":null,"constructor":null}');
    expect(withoutNulls("renameChannel", odd)).toBe(odd);
    for (const junk of [undefined, null, "x", 7, [null]]) {
      expect(withoutNulls("renameChannel", junk)).toBe(junk);
    }
  });

  it("leaves the methods asked in one of two ways as they were", () => {
    // The agents of a channel: null brings no list.
    expect(
      error("setChannelMembers", { add: ["a"], agentIds: null, id: "c" })
    ).toBeUndefined();
    expect(
      error("setChannelMembers", { add: null, agentIds: null, id: "c" })
    ).toContain("(agentIds)");
    // Who reads a channel: null is everyone, so it is one of the two ways.
    expect(
      error("setChannelPeople", { add: null, id: "c", people: null })
    ).toBeUndefined();
    expect(
      withoutNulls("setChannelPeople", { add: null, id: "c", people: null })
    ).toStrictEqual({ id: "c", people: null });
    expect(
      error("setChannelPeople", { add: ["p"], id: "c", people: null })
    ).toContain("(people)");
  });
});
