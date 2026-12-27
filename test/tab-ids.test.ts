// What a proof takes out of an address before it looks for a code there
// (test/helpers/tab-ids.ts).
import { describe, expect, it } from "vitest";

import { withoutTabId } from "./helpers/tab-ids";

const SITE = "http://127.0.0.1:4000";
// As one run of CI had them.
const CODE = "876457";
const TAB = "d51e830b-1916-4a98-b32a-8764578326fd";

describe("the id of a tab in an address", () => {
  it("isn't taken for a code that has the same digits by chance", () => {
    expect(TAB).toContain(CODE);
    expect(withoutTabId(`${SITE}/rpc?c=${TAB}`)).toBe(`${SITE}/rpc?c=`);
    expect(withoutTabId(`${SITE}/viewing?c=${TAB}`)).toBe(`${SITE}/viewing?c=`);
    expect(withoutTabId(`${SITE}/events?v=2&c=${TAB}&n=1`)).toBe(
      `${SITE}/events?v=2&c=&n=1`
    );
  });

  it.each([
    `/rpc?c=${CODE}`,
    `/rpc?c=${TAB}${CODE}`,
    `/rpc?c=${CODE}${TAB}`,
    `/rpc?c=${TAB}&code=${CODE}`,
    `/rpc?code=${CODE}&c=${TAB}`,
    `/rpc?c=${TAB}#${CODE}`,
    `/rpc?code=${TAB}`,
    `/rpc?abc=${TAB}`,
    `/sign-in/${CODE}?c=${TAB}`,
    `/sign-in/${TAB}`,
    `/#c=${TAB}`,
    `/#/sign-in?c=${TAB}`,
    `/c=${TAB}`,
  ])("still leaves a code anywhere else to be found: %s", (at) => {
    expect(withoutTabId(SITE + at)).toContain(CODE);
  });
});
