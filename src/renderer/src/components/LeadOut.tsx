// Over the field of a channel, to whoever chooses who answers there: why its lead, or the AI that chooses among its
// agents, leaves messages without an answer
// (docs/postgres-agents.md#when-no-one-is-mentioned). Said once, not at each message, and with nothing to try again.
import { useState } from "react";
import type { ReactNode } from "react";

import type { AgentReplyView } from "../../../shared/agents";
import { L } from "../../../shared/lang";
import { agentById, useStore } from "../store";
import { Icon } from "./ui";

export const LeadOut = ({
  because,
  reply,
}: {
  // The key of what the page says of why a reply failed.
  because: (reply: AgentReplyView) => string | undefined;
  reply: AgentReplyView | undefined;
}): ReactNode => {
  const agent = useStore((s) => agentById(s, reply?.agentId ?? ""));
  // Dismissed, it comes back only for another reason or another lead.
  const [dismissed, setDismissed] = useState("");
  const key = reply === undefined ? undefined : because(reply);
  if (reply === undefined || key === undefined) {
    return null;
  }
  const about = `${reply.agentId} ${key}`;
  if (about === dismissed) {
    return null;
  }
  const name =
    reply.picked === "choosing"
      ? L("ui.channelAnswers.chooser")
      : (agent?.name ?? L("ui.postgresAgents.theAgent"));
  const why =
    reply.reason === "account-private"
      ? L("ui.channelAnswers.outPrivate", { name })
      : L(key, { name });
  return (
    <div className="agent-status" role="status">
      <div className="agent-status__line is-fail">
        <Icon name="stop" size={13} />
        <span className="grow">{`${why} ${L("ui.channelAnswers.out")}`}</span>
        <button
          aria-label={L("ui.postgresAgents.dismiss")}
          className="icon-btn icon-btn--sm"
          onClick={() => {
            setDismissed(about);
          }}
          title={L("ui.postgresAgents.dismiss")}
          type="button"
        >
          <Icon name="x" size={12} />
        </button>
      </div>
    </div>
  );
};
