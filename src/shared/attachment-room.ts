// The room the files of messages take on PostgreSQL (docs/server.md, "The room for files"), as pages read it: whoever
// runs the installation, of everyone, and each person, of their own.

// Files that whoever asks may take away at once. `mark` stands for exactly these: a confirmation brings it back, and is
// refused if they are others by then. It tells nothing of them.
export interface RoomPart {
  bytes: number;
  files: number;
  mark: string;
}

// What one person could delete themselves, wherever it is.
export interface PersonRoom {
  id: string;
  name: string;
  used: number;
  suspended?: true;
  // Of it, what is in conversations whoever asks doesn't read. None: nothing is.
  unseen?: number;
  // The same, when they may take it away.
  part?: RoomPart;
}

// Never a file's name, a conversation, or how much is in the ones whoever asks doesn't read that isn't one person's: what
// only the team has comes whole, since a sum apart would say that a closed channel exists.
export interface AttachmentRoomReport {
  // The most everybody's files may take, and one person's.
  limit: number;
  personLimit: number;
  used: number;
  // When it was added up. What arrives later never goes with what is confirmed.
  until: number;
  // Who has any, the most first.
  people: PersonRoom[];
  // What nobody can delete on its own: what agents made in channels, and what was sent to a channel by someone who
  // doesn't read it any more, or who left.
  team: { used: number; part?: RoomPart };
}

// What went. None: there was nothing left of it.
export interface ReleasedRoom {
  bytes: number;
  files: number;
}

export interface LargestFiles {
  messageId: string;
  conversationId: string;
  threadId?: string;
  at: number;
  bytes: number;
  names: string[];
  // Who made them, when it was an agent: they go with the conversation.
  agentId?: string;
}

export interface MyAttachmentRoom {
  limit: number;
  used: number;
  // Of the messages they still read, the ones whose files take the most.
  largest: LargestFiles[];
}

// How many of those come at once.
export const LARGEST_FILES = 20;
