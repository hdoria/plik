// The month's limit on AI use of one agent or of one person (PostgreSQL,
// docs/postgres-reports.md#monthly-limit): on the agent's page and over People
// and roles for whoever runs the installation, and in "Your access" for the
// person it is of, who only reads it. The server decides each again.
import { useCallback } from "react";
import type { ReactNode } from "react";

import type { LimitOf, MonthlyLimit } from "../../../shared/ai-limit";
import { L } from "../../../shared/lang";
import type { Agent } from "../../../shared/types";
import { call } from "../rpc";
import { onPostgres, serves } from "../served";
import { useStore } from "../store";
import { Answered, OneVoice, useAnswer } from "./agent-answer";
import { LimitForm, LimitUse } from "./AiLimit";
import { Modal } from "./Modal";
import { Card } from "./Pages";

// Each of its own: an older server has neither.
export const readsAiLimits = (): boolean => onPostgres() && serves("aiLimitOf");
export const setsAiLimits = (): boolean =>
  readsAiLimits() && serves("setAiLimitOf");

interface Whose {
  id: string;
  of: LimitOf;
}

const LimitOfOne = ({
  children,
  id,
  name,
  of,
  reached,
}: Whose & {
  children?: (limit: MonthlyLimit) => ReactNode;
  // What the place is called while it comes, and what its bar is.
  name: string;
  reached: string;
}): ReactNode => {
  const answer = useAnswer(
    useCallback(async () => await call("aiLimitOf", { id, of }), [id, of]),
    // What every change to a limit sends.
    useStore((s) => s.aiRev)
  );
  return (
    <Answered answer={answer} keeps name={name}>
      {(limit) => (
        <div className="usage-limit__one">
          <LimitUse {...limit} reached={reached} title={name} />
          {children?.(limit)}
        </div>
      )}
    </Answered>
  );
};

const Editable = ({
  id,
  of,
  ...words
}: Whose & { name: string; reached: string }): ReactNode => (
  <LimitOfOne id={id} of={of} {...words}>
    {({ limit }) => (
      <LimitForm
        key={limit ?? "none"}
        limit={limit}
        onSave={async (tokens) => {
          await call("setAiLimitOf", { id, of, tokens });
        }}
      />
    )}
  </LimitOfOne>
);

export const AgentAiLimit = ({ agent }: { agent: Agent }): ReactNode => (
  <Card lead={L("ui.aiLimit.agentAbout")} title={L("ui.aiLimit.agentTitle")}>
    <Editable
      id={agent.id}
      name={L("ui.aiLimit.agentTitle")}
      of="agent"
      reached={L("ui.aiLimit.agentReached")}
    />
  </Card>
);

export const PersonAiLimitDialog = ({
  onClose,
  person,
}: {
  onClose: () => void;
  person: { id: string; name: string };
}): ReactNode => (
  <Modal
    onClose={onClose}
    title={L("ui.aiLimit.personOf", { name: person.name })}
  >
    <p className="muted small">{L("ui.aiLimit.personAbout")}</p>
    <OneVoice>
      <Editable
        id={person.id}
        name={L("ui.aiLimit.person")}
        of="person"
        reached={L("ui.aiLimit.personReached")}
      />
    </OneVoice>
  </Modal>
);

export const MyAiUse = ({ id }: { id: string }): ReactNode => (
  <div className="people-roles__ai-use">
    <h3>{L("ui.aiLimit.mine")}</h3>
    <LimitOfOne
      id={id}
      name={L("ui.aiLimit.mine")}
      of="person"
      reached={L("ui.aiLimit.mineReached")}
    />
  </div>
);
