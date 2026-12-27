// Where each person stopped reading, which the web page keeps in the browser
// (`localStorage`) in one key for each server and person
// (src/renderer/src/reading-places.ts). The app takes them out when it hears
// that the device was signed out (src/renderer/src/signed-out.ts), and other
// people's when it opens for someone. So do the page to sign in and the one of
// who was removed, which know no person and go by how the name starts and ends
// (src/server/forget-texts.ts).
export const READING_PLACES = {
  end: ".reading",
  start: "popos.places.",
} as const;

// The most messages, replies included, that a conversation brings to open where
// the person stopped. Past them it opens at its end, as on a first visit: with
// 10,000 it took several times as long to open (#821). A single page is never
// too many, for scrolling up brings it too.
export const REOPEN_MOST = 1000;
