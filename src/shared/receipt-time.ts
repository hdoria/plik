// How long the server recognizes a send that is asked again, by its own clock
// (src/core/postgres/message-receipts.ts). Past this the same id writes another
// message, so the page no longer asks with it (src/renderer/src/server-clock.ts).
export const RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60_000;
