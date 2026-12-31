// What a device may be told of while the app is closed (docs/postgres-push.md).

// Everything, only what is for its person, or nothing.
export const PUSH_LEVELS = ["all", "mine", "off"] as const;
export type PushLevel = (typeof PUSH_LEVELS)[number];

// Why a device is told, the most pressing first. All but `message` are for
// its person: something to approve, a question to answer, their name, an
// answer in a thread they follow, what someone wrote only to them, a file in
// Documentos that waits for their yes, a change proposed to the wiki that waits
// for the same, a month's limit on AI use that is near, the team's room for files
// nearly full.
export type PushWhy =
  | "approval"
  | "question"
  | "mention"
  | "reply"
  | "direct"
  | "document"
  | "wiki"
  | "limit"
  | "room"
  | "message";

// What a touch opens, by its ids: a conversation, on that thread when there is
// one, a file in Documentos, a change proposed to the wiki, or what waits "For
// you".
export type PushOpens =
  | { conversationId: string; threadId?: string }
  | { documentId: string; folderId: string }
  | { changeId: string }
  | { page: "approvals" };

// What reaches the service worker of the page, and nothing else: no words, no
// name, no channel, no folder, no page of the wiki.
export type PushNote = PushOpens & {
  body: string;
  // Sounds again when it takes the place of one already on screen.
  again: boolean;
  tag: string;
  title: string;
};

// What a page hands over for its browser, once it was allowed to.
export interface PushSubscribed {
  auth: string;
  endpoint: string;
  p256dh: string;
}
