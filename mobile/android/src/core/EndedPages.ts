/**
 * The system ends the pages inside the app to free memory, and one more in its place is enough then. A page that ends
 * each one it's opened in would go on without end: after this many, one right after the other, none comes by itself.
 */
export const PAGES = 3

/** A screen can stay open for days and lose its page many times: only a page that ends this soon (ms) counts as its own doing. */
export const SOON = 30_000
