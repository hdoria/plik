// Which of the memories open to be changed the server has no more
// (components/AgentMemories.tsx). The phone apps go by the same rule:
// `compare`, in their AgentMemories.
import type { AgentMemoryList } from "../../shared/agent-memories";

// Once `list` came: those `deleted` before it and those `open`, by their ids.
// One in the list is there. One that isn't was deleted if the list is whole.
// Past the end of a list cut short it may be there, unless the server had
// already said that it wasn't.
export const deletedAfter = (
  list: AgentMemoryList,
  deleted: readonly string[],
  open: readonly string[]
): string[] => {
  const there = new Set(list.memories.map((m) => m.id));
  const lacking = new Set(list.more ? deleted : [...deleted, ...open]);
  return [...lacking].filter((id) => !there.has(id));
};
