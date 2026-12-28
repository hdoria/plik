// How much one act of a hand may be (acts.ts). In a file of their own because the
// page that sends the acts keeps to them too (src/renderer/src/desk-acts.ts).
export const ACT_LIMITS = {
  clicks: 3,
  scroll: 30,
  // Of a text, those that take longer (isQuick). All of it has to fit in the time
  // the server waits, also in a box with much to do: whoever is told that it
  // failed, and tries again, would have it twice.
  slow: 250,
  text: 2000,
} as const;
