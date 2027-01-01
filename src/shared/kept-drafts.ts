// What someone wrote in a message field and has not sent, which the web page keeps
// in the browser (`localStorage`) for when they close it and come back, in one key
// for each server, person, conversation and thread (src/renderer/src/kept-drafts.ts).
// The app takes them out when it hears that the device was signed out
// (src/renderer/src/signed-out.ts), and other people's when it opens for someone.
// So do the page to sign in and the one of who was removed, which know no person
// and go by how the name starts and ends (src/server/forget-texts.ts).
export const KEPT_DRAFTS = { end: ".draft", start: "popos.drafts." } as const;
