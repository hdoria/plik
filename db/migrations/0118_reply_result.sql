ALTER TABLE messages ADD COLUMN reply_result jsonb;

ALTER TABLE reply_receipts DROP CONSTRAINT reply_receipts_tool_check;
ALTER TABLE reply_receipts ADD CONSTRAINT reply_receipts_tool_check CHECK (tool IN (
  'create_channel', 'create_task', 'create_routine', 'create_wiki_page', 'edit_wiki_page', 'create_document', 'remember',
  'ask_question', 'wiki_index', 'wiki_search', 'wiki_read', 'docs_list', 'docs_search', 'docs_read', 'list_skills',
  'read_skill', 'search_memories', 'search_threads', 'read_thread', 'service_tools', 'service_read', 'service_propose',
  'make_file', 'run_code', 'web_read', 'web_search', 'web_open', 'use_network', 'deliver_result'
));
