-- An agent asks whoever called it for the internet (src/shared/agent-computer-tools.ts, docs/agent-computers.md): approved,
-- one new attempt at that same answer opens its computer with a way out. It is the only attempt that keeps the files
-- agreed to with the message, since the yes is for the request as it was sent.
ALTER TABLE agent_replies ADD COLUMN uses_network boolean NOT NULL DEFAULT false;
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_uses_network_check CHECK (parent_reply_id IS NOT NULL OR NOT uses_network);
ALTER TABLE agent_replies DROP CONSTRAINT agent_replies_sharing_check;
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_sharing_check CHECK (
  parent_reply_id IS NULL OR ((uses_network OR NOT shares_files) AND NOT shares_personal_docs)
);

-- Its args are why it asks, in the agent's words, and whether code ran or something from outside was read before.
ALTER TABLE tool_approvals DROP CONSTRAINT tool_approvals_tool_check;
ALTER TABLE tool_approvals ADD CONSTRAINT tool_approvals_tool_check CHECK (tool IN (
  'create_channel', 'create_task', 'create_routine', 'create_wiki_page', 'edit_wiki_page', 'create_document', 'remember',
  'use_network', 'service_propose'
));

-- Receipts store the operation name only, never why.
ALTER TABLE reply_receipts DROP CONSTRAINT reply_receipts_tool_check;
ALTER TABLE reply_receipts ADD CONSTRAINT reply_receipts_tool_check CHECK (tool IN (
  'create_channel', 'create_task', 'create_routine', 'create_wiki_page', 'edit_wiki_page', 'create_document', 'remember',
  'ask_question', 'wiki_index', 'wiki_search', 'wiki_read', 'docs_list', 'docs_search', 'docs_read', 'list_skills',
  'read_skill', 'search_memories', 'search_threads', 'read_thread', 'service_tools', 'service_read', 'service_propose',
  'make_file', 'run_code', 'web_read', 'web_search', 'web_open', 'use_network'
));

-- One approved that only came to start a day later, after a stopped server, opens nothing and says so.
ALTER TABLE agent_replies DROP CONSTRAINT agent_replies_reason_check;
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_reason_check CHECK (reason IN (
  'not-configured', 'timeout', 'rate-limited', 'unavailable', 'rejected', 'refusal', 'incomplete', 'empty', 'network',
  'interrupted', 'revoked', 'provider-unavailable', 'files-unsupported', 'signed-out', 'plan-limit', 'program-missing',
  'account-managed', 'account-private', 'spending-limit', 'page-edited', 'approval-late'
));
