// Who gets into a folder, changed row by row (src/shared/folder-change.ts), and what the door takes for it
// (docFolderSave in src/shared/rpc-shapes.ts), with pages and servers of before and after the change.
import { beforeEach, describe, expect, it } from "vitest";

import { noAccess } from "../src/shared/docs";
import type { FolderAccess } from "../src/shared/docs";
import {
  accessAfter,
  changeBetween,
  cleanFolderChange,
  sameAccess,
} from "../src/shared/folder-change";
import { setLang } from "../src/shared/lang";
import { paramsError } from "../src/shared/rpc-shapes";

const access = (more: Partial<FolderAccess> = {}): FolderAccess => ({
  ...noAccess(),
  ...more,
});

describe("one person's change over what the folder says now", () => {
  const OWN = access({
    agents: { leo: "read" },
    allAgents: "read",
    everyone: "view",
    people: { ana: "view", bruno: "edit" },
    sectors: { sales: "write" },
  });

  it("changes only the rows it names", () => {
    expect(
      accessAfter(OWN, noAccess(), { people: { davi: "view" } })
    ).toStrictEqual({ ...OWN, people: { ...OWN.people, davi: "view" } });
    expect(
      accessAfter(OWN, noAccess(), {
        agents: { leo: null },
        allAgents: null,
        everyone: null,
        people: { ana: "edit", bruno: null, nobody: null },
        sectors: { sales: "read" },
      })
    ).toStrictEqual(
      access({ people: { ana: "edit" }, sectors: { sales: "read" } })
    );
    expect(accessAfter(OWN, noAccess(), {})).toStrictEqual(OWN);
  });

  it("starts from what the folder above says now, for one that follows it", () => {
    const above = access({ people: { ana: "view" } });
    expect(
      accessAfter(null, above, { people: { davi: "edit" } })
    ).toStrictEqual(access({ people: { ana: "view", davi: "edit" } }));
    // A row that changes nothing leaves it following.
    expect(
      accessAfter(null, above, { people: { ana: "view", davi: null } })
    ).toBeNull();
    expect(accessAfter(null, above, { follows: true })).toBeNull();
    // Its own from now on, saying the same.
    expect(accessAfter(null, above, { follows: false })).toStrictEqual(above);
    // One with its own rule keeps it, even when it says the same as the one above.
    expect(
      accessAfter(OWN, above, {
        agents: { leo: null },
        allAgents: null,
        everyone: null,
        people: { bruno: null },
        sectors: { sales: null },
      })
    ).toStrictEqual(above);
  });

  it("lets go of what the folder says of its own to follow the one above again", () => {
    const above = access({ people: { ana: "view" } });
    expect(accessAfter(OWN, above, { follows: true })).toBeNull();
    expect(
      accessAfter(OWN, above, { follows: true, people: { davi: "view" } })
    ).toStrictEqual(access({ people: { ana: "view", davi: "view" } }));
  });

  it("drops whoever isn't here and levels there aren't, and keeps what is taken away", () => {
    const asked = {
      agents: { ghost: "read", leo: null },
      allAgents: "all",
      everyone: null,
      people: { ana: "boss", bruno: "edit", ghost: "edit" },
      sectors: { leo: "write" },
    };
    expect(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what a page could send
      cleanFolderChange(asked as never, ["ana", "bruno"], ["leo"])
    ).toStrictEqual({
      agents: { leo: null },
      everyone: null,
      people: { bruno: "edit" },
      sectors: { leo: "write" },
    });
  });

  it("finds the rows between two rules, and applying them gives the second", () => {
    const rules = [
      OWN,
      access(),
      access({ everyone: "edit", people: { ana: "edit", carla: "view" } }),
      access({ allAgents: "write", sectors: { law: "read" } }),
    ];
    for (const from of rules) {
      for (const to of rules) {
        const change = changeBetween(from, to);
        expect(change === undefined).toBe(from === to);
        expect(accessAfter(from, noAccess(), change ?? {})).toStrictEqual(to);
      }
    }
    expect(
      changeBetween(OWN, { ...OWN, people: { bruno: "edit" } })
    ).toStrictEqual({ people: { ana: null } });
  });

  it("knows the same rule however its rows were written", () => {
    const [ana, bia] = [{ ana: "view" }, { bia: "edit" }] as const;
    expect(
      sameAccess(
        access({ people: { ...ana, ...bia } }),
        access({ people: { ...bia, ...ana } })
      )
    ).toBeTruthy();
    expect(sameAccess(null, null)).toBeTruthy();
    expect(sameAccess(access(), null)).toBeFalsy();
    for (const more of [
      { everyone: "view" },
      { allAgents: "read" },
      { people: ana },
      { sectors: { ana: "read" } },
      { agents: { ana: "read" } },
    ] as const) {
      expect(sameAccess(access(more), access())).toBeFalsy();
      expect(sameAccess(access(), access(more))).toBeFalsy();
    }
    expect(
      sameAccess(access({ people: ana }), access({ people: { ana: "edit" } }))
    ).toBeFalsy();
  });
});

const door = (params: object) => paramsError("docFolderSave", params);

describe("the door", () => {
  const RELOAD =
    "This page is out of date. Reload it to change who gets into the folder.";
  const WHOLE = access({ people: { bruno: "edit" } });
  // What every page sent before this change, for any save.
  const before = { id: "f1", name: "Fees", parentId: null, rule: "" };

  beforeEach(() => {
    setLang("en");
  });

  it("asks a page from before to reload, when it sends the whole list or follows the one above", () => {
    expect(door({ ...before, access: WHOLE })).toBe(RELOAD);
    expect(door({ ...before, access: null })).toBe(RELOAD);
    expect(door({ ...before, access: WHOLE, accessChange: {} })).toBe(RELOAD);
  });

  it("takes from it a new name, what the folder is for, and approval", () => {
    expect(door(before)).toBeUndefined();
    expect(door({ ...before, needsApproval: true })).toBeUndefined();
  });

  it("takes only what changed of a folder that exists", () => {
    const change = { people: { bruno: null } };
    for (const params of [
      { accessChange: change },
      { name: "Fees 2030" },
      { rule: "What goes out" },
      { needsApproval: false },
    ]) {
      expect(door({ id: "f1", ...params })).toBeUndefined();
    }
    expect(door({ accessChange: "all", id: "f1" })).toBe(
      "Invalid request (accessChange)."
    );
  });

  it("wants a new folder whole, with nothing to change in it yet", () => {
    const made = { name: "Fees", parentId: null, rule: "" };
    expect(door(made)).toBeUndefined();
    expect(door({ ...made, access: WHOLE })).toBeUndefined();
    expect(door({ name: "Fees", rule: "" })).toBe(
      "Invalid request (parentId)."
    );
    expect(door({ parentId: null, rule: "" })).toBe("Invalid request (name).");
    expect(door({ ...made, name: null })).toBe("Invalid request (name).");
    expect(door({ name: "Fees", parentId: null })).toBe(
      "Invalid request (rule)."
    );
    expect(door({ ...made, accessChange: {} })).toBe(
      "Invalid request (accessChange)."
    );
  });
});
