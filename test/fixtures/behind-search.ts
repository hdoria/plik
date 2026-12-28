// What a browser opens on the page of test/fixtures/held-esc.ts, for the app's search to come up over it
// (test/search-esc-browser.test.ts): a to-do on the board, a conversation with a picture and a thread, and a document in a
// folder.
import { confirmDialog } from "../../src/renderer/src/confirm";
import { noAccess } from "../../src/shared/docs";
import type { DocsTree } from "../../src/shared/docs";
import type { Message, Task } from "../../src/shared/types";

const messageOf = (id: string, text: string, threadId?: string): Message => ({
  at: 1,
  author: { id: "raven", kind: "person" },
  conversationId: "sales",
  id,
  text,
  ...(threadId === undefined ? {} : { threadId }),
});
export const messages: Message[] = [
  {
    ...messageOf("offer", "The offer is out."),
    attachments: [
      {
        agentId: "",
        conversationId: "sales",
        createdAt: 1,
        id: "poster",
        kind: "image",
        messageId: "offer",
        name: "poster.svg",
        size: 1,
        source: "",
        title: "Poster",
      },
    ],
  },
  messageOf("answer", "They said yes.", "offer"),
];

export const task: Task = {
  createdAt: 1,
  id: "water",
  owner: "raven",
  position: 1,
  title: "Water the seedlings",
};

const by = "person:raven";
export const docs: DocsTree = {
  can: { deals: "edit" },
  dates: [],
  docs: [
    {
      catalogedAt: null,
      createdAt: 1,
      createdBy: by,
      filing: null,
      folderId: "deals",
      hash: "1",
      id: "contract",
      kind: "text",
      name: "contract.txt",
      officialVersion: null,
      origin: {},
      routineId: null,
      size: 7,
      status: null,
      statusAt: null,
      statusBy: null,
      statusNote: "",
      summary: "",
      trashedAt: null,
      updatedAt: 1,
      updatedBy: by,
      version: 1,
    },
  ],
  folders: [
    {
      access: noAccess(),
      createdAt: 1,
      createdBy: by,
      id: "deals",
      name: "Deals",
      needsApproval: false,
      parentId: null,
      privateTo: null,
      rule: "",
    },
  ],
  forAll: [],
};

// A question that comes up by itself, over what is open.
export const ask = (): void => {
  void confirmDialog({ confirm: "Yes", title: "Leave it?" });
};
