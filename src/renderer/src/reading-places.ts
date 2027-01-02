// Where each conversation was left, for it to open there again (return-place.ts): the row at the top of the screen, how
// far from the top it was, when it was said and the row after it. Never what any of them says.
//
// The desktop app keeps them for a workspace and its person (session.ts). A server's page keeps them for that server,
// which is its address with its folder, and for the person: two people may sign in on one browser, and neither opens
// where the other stopped.
import { folderOf } from "../../shared/base-path";
import { READING_PLACES } from "../../shared/reading-places";
import { sessionScope } from "./session";

// `at` and `next`: for when the row itself is not there any more.
export interface Position {
  at?: number;
  id: string;
  next?: string;
  offset: number;
}

const KEPT = 40;
// Closer than this to the end of the list is at its end, and that is where it opens anyway.
const AT_END = 60;

// Until this page goes, which is a moment after it hears that this device was signed out: it writes once more on its way.
let signedOut = false;

const ofServer = (): string =>
  `${READING_PLACES.start}${folderOf(location.pathname)} `;
const keyFor = (personId: string): string =>
  sessionScope() === ""
    ? `${ofServer()}${personId}${READING_PLACES.end}`
    : `${sessionScope()}reading`;

// A conversation, or a thread of it: the name says which conversation, to drop them together.
export const placeName = (conversationId: string, rootId?: string): string =>
  rootId === undefined
    ? `chat/${conversationId}`
    : `thread/${conversationId}/${rootId}`;
const conversationOf = (name: string): string | undefined => name.split("/")[1];

const isPosition = (value: unknown): value is Position =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "offset" in value &&
  Number.isFinite(value.offset);

const placesOf = (personId: string): [string, Position][] => {
  try {
    const kept: unknown = JSON.parse(
      localStorage.getItem(keyFor(personId)) ?? "{}"
    );
    return Object.entries(kept ?? {}).filter(
      (entry): entry is [string, Position] => isPosition(entry[1])
    );
  } catch {
    // Storage is off, or what is there is something else.
    return [];
  }
};
const keepPlaces = (personId: string, places: [string, Position][]): void => {
  if (signedOut || personId === "") {
    return;
  }
  try {
    if (places.length === 0) {
      localStorage.removeItem(keyFor(personId));
      return;
    }
    localStorage.setItem(
      keyFor(personId),
      JSON.stringify(Object.fromEntries(places.slice(-KEPT)))
    );
  } catch {
    // Off or full: the conversation opens at its end.
  }
};

export const placeIn = (personId: string, name: string): Position | undefined =>
  placesOf(personId).find(([kept]) => kept === `${name} lost`)?.[1];

// What is on the screen now. `atOf`: when a message was said.
export const keepPlace = (
  personId: string,
  name: string,
  {
    atOf,
    list,
  }: { atOf: (id: string) => number | undefined; list: HTMLElement }
): void => {
  if (list.clientHeight === 0) {
    return;
  }
  const { top } = list.getBoundingClientRect();
  const rows = [...list.querySelectorAll<HTMLElement>(":scope > [data-id]")];
  const first = rows.findIndex((r) => r.getBoundingClientRect().bottom > top);
  const row = rows.at(first);
  const id = row?.dataset.id;
  const places = placesOf(personId).filter(([kept]) => kept !== name);
  if (
    row !== undefined &&
    id !== undefined &&
    first !== -1 &&
    list.scrollHeight - list.scrollTop - list.clientHeight > AT_END
  ) {
    const offset = row.getBoundingClientRect().top - top;
    const next = rows.at(first + 1)?.dataset.id;
    places.push([name, { at: atOf(id), id, next, offset }]);
  }
  keepPlaces(personId, places);
};

const dropPlaces = (
  personId: string,
  mine: (name: string) => boolean
): void => {
  const places = placesOf(personId);
  const left = places.filter(([name]) => !mine(name));
  if (left.length < places.length) {
    keepPlaces(personId, left);
  }
};

// What a notice names: the conversation something came to, and the thread it came to there.
export interface Notice {
  conversationId: string;
  threadId?: string | undefined;
}

// The list on the screen that a notice is about goes to its end (return-place.ts).
export const NOTICED = "popos:noticed";

// Someone who opens a notice comes for what just arrived, not to go on reading.
export const openForNotice = (
  personId: string,
  notice: Notice | undefined
): void => {
  if (notice !== undefined) {
    const { conversationId, threadId } = notice;
    const names = new Set([
      placeName(conversationId),
      placeName(conversationId, threadId),
    ]);
    dropPlaces(personId, (name) => names.has(name));
    window.dispatchEvent(
      new CustomEvent(NOTICED, { detail: placeName(conversationId, threadId) })
    );
  }
};

// The person doesn't read this conversation any more.
export const forgetConversation = (
  personId: string,
  conversationId: string
): void => {
  dropPlaces(personId, (name) => conversationOf(name) === conversationId);
};

const dropKeys = (mine: (key: string) => boolean): void => {
  try {
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith(READING_PLACES.start) &&
        key.endsWith(READING_PLACES.end) &&
        mine(key)
      ) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage is off: nothing was kept.
  }
};

// As soon as the page knows who it is and what they read (store.ts): with a link, someone may sign in after another
// person without the page to sign in between them, and a conversation may have been lost while this was closed.
export const openPlaces = (
  personId: string,
  conversations: { id: string }[]
): void => {
  dropKeys((key) => key.startsWith(ofServer()) && key !== keyFor(personId));
  const here = new Set(conversations.map(({ id }) => id));
  dropPlaces(personId, (name) => !here.has(conversationOf(name) ?? ""));
};

// This device was signed out: no place stays in it, whoever's it was.
export const forgetPlaces = (): void => {
  signedOut = true;
  dropKeys(() => true);
};
