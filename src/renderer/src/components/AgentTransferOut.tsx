// What the package of another app has and an import doesn't bring: each kind by the
// names it has there, with what the agent goes without here
// (docs/agent-transfer.md, "From OpenClaw").
import type { ReactNode } from "react";

import type {
  AgentFileOut,
  AgentFilePreview,
} from "../../../shared/agent-transfer";
import { L } from "../../../shared/lang";
import { ScrolledText } from "./ScrolledText";

const OUT: Record<AgentFileOut["what"], string> = {
  connections: "ui.agentTransfer.out.connections",
  files: "ui.agentTransfer.out.files",
  "first-run": "ui.agentTransfer.out.firstRun",
  plugins: "ui.agentTransfer.out.plugins",
  routines: "ui.agentTransfer.out.routines",
  settings: "ui.agentTransfer.out.settings",
  "skill-parts": "ui.agentTransfer.out.skillParts",
  skills: "ui.agentTransfer.out.skills",
  unknown: "ui.agentTransfer.out.unknown",
};

const NONE: never[] = [];

// The names are the package's, and could be written as if this page said them: they
// go in the box of what a file says, and not in a sentence.
export const Out = ({ out = NONE }: Pick<AgentFilePreview, "out">): ReactNode =>
  out.length > 0 && (
    <section className="note">
      <strong>{L("ui.agentTransfer.out")}</strong>
      <ul className="agent-transfer__list">
        {out.map(({ more = 0, names, what }) => (
          <li key={what}>
            {L(OUT[what])}
            <ScrolledText
              as="pre"
              className="agent-transfer__words"
              label={L(OUT[what])}
              text={names.join("\n")}
            />
            {more > 0 && (
              <span className="hint">
                {L("ui.agentTransfer.out.more", { n: more })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
