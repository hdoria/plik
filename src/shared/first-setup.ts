// What a new installation still lacks before its owner gets a first answer: an
// agent, and an AI for it (docs/first-setup.md). The server reads the facts and
// decides here; a page only shows what this says.

// What the owner's preferences keep of it. Unset: they never began.
export const FIRST_SETUP_MARKS = ["started", "later"] as const;
export type FirstSetupMark = (typeof FIRST_SETUP_MARKS)[number];

export interface FirstSetup {
  // The agent it goes on with. Unset: none was made here yet.
  agentId?: string;
  // Put off: the app opens, and says what is missing.
  later: boolean;
}

export interface FirstSetupFacts {
  // The oldest agent not set aside.
  agentId?: string | undefined;
  // Agents and AI there are or ever were. What an owner took away later is
  // their choice, not a new installation.
  hadAgent: boolean;
  hadAi: boolean;
  mark: unknown;
  owner: boolean;
  // A team that came with the installation waits for them (ready-team.ts).
  team: boolean;
}

// Null: nothing is missing, or it isn't this person's to do. A team that waits
// opens it on an installation that had an AI from the start, as with a key in the
// server's settings. Not on one with an agent: there a notice says that it waits.
export const firstSetupOf = ({
  agentId,
  hadAgent,
  hadAi,
  mark,
  owner,
  team,
}: FirstSetupFacts): FirstSetup | null => {
  const began = FIRST_SETUP_MARKS.some((m) => m === mark);
  const older = hadAgent || (hadAi && !team);
  if (!owner || (hadAgent && hadAi) || (!began && older)) {
    return null;
  }
  const later = mark === "later";
  if (!hadAgent) {
    return { later };
  }
  return agentId === undefined ? null : { agentId, later };
};
