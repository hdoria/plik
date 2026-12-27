// The random id a page gives itself, in the `c` of the addresses it asks its
// server (src/server/index.ts, WEB). Six digits of it can be the same as a
// code someone was sent, and a proof that no code got into an address would
// blame it. Only a whole id goes, and only from there: whatever else is in the
// address, or stuck to the id, stays to be found.
const TAB_ID =
  /(?<=^[^?#]*\?(?:[^#]*&)?c=)[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}(?=[&#]|$)/u;

export const withoutTabId = (address: string): string =>
  address.replace(TAB_ID, "");
