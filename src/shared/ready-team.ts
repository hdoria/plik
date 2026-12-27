// The agents file that whoever made the installation handed over for its owner
// (docs/first-setup.md, "A team that came with the installation"). It waits on the
// server until the owner, who sees all of it first, brings it in or turns it down.
import type { AgentFilePreview } from "./agent-transfer";

export interface ReadyTeam {
  // Which file this is. Bringing it in or turning it down says it back, so what
  // comes in is what was seen.
  id: string;
  preview?: AgentFilePreview;
  // Why it can't come in now, in place of the preview.
  refused?: string;
}
