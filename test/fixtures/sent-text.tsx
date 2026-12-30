// The cards of what an agent asks to send to a connected service, over the field, for a browser to read them from the
// keyboard (test/sent-text-browser.test.ts). The page has the replies the test gives it, the newest first, between two
// buttons.
import { createRoot } from "react-dom/client";

import { ToolProposals } from "../../src/renderer/src/components/PostgresToolApprovals";
import { setServed } from "../../src/renderer/src/served";
import type { AgentReplyView } from "../../src/shared/agents";
import { setLang } from "../../src/shared/lang";

import "../../src/renderer/src/styles.css";
import "../../src/renderer/src/postgres-agents.css";

setLang("en");
setServed({ postgres: { methods: ["decideApproval"] } });
const host = document.querySelector("#root");
const root = host && createRoot(host);
const showReplies = (replies: AgentReplyView[]): void => {
  root?.render(
    <>
      <button type="button">Before</button>
      <ToolProposals replies={replies} />
      <button type="button">After</button>
    </>
  );
};
export type ShowReplies = typeof showReplies;
Object.assign(window, { showReplies });
showReplies([]);
