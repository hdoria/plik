// A field sent as null is the field left out, unless null is an answer there or the field limits the call
// (withoutNulls, src/shared/rpc-shapes.ts): every method of the contract, with no server. What it changes in a call is
// asked of each installation in test/null-fields-core.test.ts and test/postgres-null-fields.test.ts.
import { describe, expect, it } from "vitest";

import type { Method } from "../src/shared/rpc";
import { paramsError, SHAPES, withoutNulls } from "../src/shared/rpc-shapes";

// Left out, these check less or reach more: null there is refused, and never read as left out.
const REFUSED = [
  "addFromStore.version",
  "applyProposal.index",
  "connectCompanySignIn.clientSecret",
  "createInvite.access",
  "createInvite.email",
  "createSharedInvite.access",
  "dismissProposal.index",
  "docAddVersion.audience",
  "docAsk.docId",
  "docAsk.folderId",
  "docFolderSave.id",
  "docFolderSave.needsApproval",
  "docRestoreVersion.audience",
  "docRestoreVersion.expectedVersion",
  "docRestoreVersion.folderId",
  "editConnection.app",
  "editConnection.confirmedOrigin",
  "editConnection.token",
  "editConnection.url",
  "editMessage.answerAgain",
  "editMessage.expectedAt",
  "invitePerson.access",
  "invitePerson.email",
  "reconnectService.revision",
  "renewInvite.email",
  "reviewFromStore.version",
  "showVersion.expectedAt",
  "undoProposal.index",
  "wikiRemove.expectedHash",
  "wikiRestore.expectedHash",
  "wikiSave.expectedHash",
];

// oxlint-disable-next-line no-unsafe-type-assertion -- SHAPES has every method, and only those
const METHODS = Object.keys(SHAPES) as Method[];
const FIELDS = METHODS.flatMap((method) =>
  Object.entries(SHAPES[method]).map(([field, spec]) => ({
    field,
    method,
    name: `${method}.${field}`,
    spec,
  }))
);
const LEAVABLE = FIELDS.filter(
  ({ spec }) => spec.endsWith("?") && !spec.includes("|null")
);

const VALUES: Record<string, unknown> = { S: [], a: [], b: true, n: 1, o: {} };
// What a call of this method can't do without, with nothing real in it.
const needed = (method: Method): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(SHAPES[method]).flatMap(([field, spec]) =>
      spec.endsWith("?")
        ? []
        : [
            [
              field,
              spec.startsWith("[")
                ? spec.slice(1, -1).split(",")[0]
                : (VALUES[spec.replace("|null", "")] ?? "x"),
            ],
          ]
    )
  );
const error = (method: Method, params: unknown): string | undefined =>
  paramsError(method, withoutNulls(method, params));

describe("a field sent as null, before a call reaches its handler", () => {
  it("is left out wherever it may be, or refused where it limits the call", () => {
    expect(LEAVABLE.length).toBeGreaterThan(200);
    const asked = LEAVABLE.map(({ field, method, name }) => {
      const read = withoutNulls(method, { ...needed(method), [field]: null });
      const refused =
        paramsError(method, read)?.includes(`(${field})`) === true;
      return { name, read, refused, without: needed(method) };
    });
    // Those that limit the call stay in it, for paramsError to refuse.
    const kept = asked.filter(({ name }) => REFUSED.includes(name));
    expect(kept.map(({ name }) => name).toSorted()).toStrictEqual(REFUSED);
    expect(kept.filter(({ refused }) => !refused)).toStrictEqual([]);
    const leftOut = asked.filter((one) => !kept.includes(one));
    for (const { name, read, without } of leftOut) {
      expect({ [name]: read }).toStrictEqual({ [name]: without });
    }
  });

  it("stays where null is an answer, and where the field is required", () => {
    const kept = FIELDS.filter((one) => !LEAVABLE.includes(one));
    expect(
      kept.filter(({ spec }) => spec.includes("|null")).length
    ).toBeGreaterThan(20);
    for (const { field, method, name } of kept) {
      expect({
        [name]: withoutNulls(method, { [field]: null }),
      }).toStrictEqual({ [name]: { [field]: null } });
    }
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
