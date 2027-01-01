// Under a message that gave files of Documents to the agents it called: which
// ones each got, in which version, and where the file is by now
// (docs/postgres-agents.md, "A file of Documents"). Only whoever asked has it.
import type { ReactNode } from "react";

import type { ReplyDocument } from "../../../shared/chosen-documents";
import { L } from "../../../shared/lang";
import type { Message } from "../../../shared/types";
import { useAgentReplies } from "../postgres-agents";
import { useStore } from "../store";
import { Icon } from "./ui";

const documentText = ({ current, name, version }: ReplyDocument): string =>
  L(
    current === version
      ? "ui.chosenDocuments.nameAndVersion"
      : "ui.chosenDocuments.nameAndOlder",
    { current, n: version, name }
  );

export function GivenDocuments({
  message,
}: {
  message: Pick<Message, "conversationId" | "deletedAt" | "id">;
}): ReactNode {
  const agents = useStore((s) => s.agents);
  const given = useAgentReplies(message.conversationId).filter(
    (r) => r.requestId === message.id && r.documents !== undefined
  );
  if (message.deletedAt !== undefined || given.length === 0) {
    return null;
  }
  return (
    <ul className="backstage given-documents">
      {given.map(({ agentId, documents = [], id }) => (
        <li key={id}>
          <Icon name="folder" size={12} />{" "}
          {L("ui.chosenDocuments.given", {
            name:
              agents.find((a) => a.id === agentId)?.name ??
              L("ui.postgresAgents.theAgent"),
          })}{" "}
          {documents.map(documentText).join("; ")}
        </li>
      ))}
    </ul>
  );
}
