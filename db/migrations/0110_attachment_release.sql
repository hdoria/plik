-- How many files whoever runs the installation took from a message to make room (src/core/postgres/attachment-release.ts,
-- docs/server.md, "The room for files"). Its words stay, and the page says so where the files were. None: nothing was taken.
ALTER TABLE messages ADD COLUMN files_removed integer;
ALTER TABLE messages ADD CONSTRAINT messages_files_removed_check CHECK (files_removed > 0);

-- An agent that was still to read them says so.
ALTER TABLE agent_replies DROP CONSTRAINT agent_replies_reason_check;
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_reason_check CHECK (reason IN (
  'not-configured', 'timeout', 'rate-limited', 'unavailable', 'rejected', 'refusal', 'incomplete', 'empty', 'network',
  'interrupted', 'revoked', 'provider-unavailable', 'files-unsupported', 'signed-out', 'plan-limit', 'program-missing',
  'account-managed', 'account-private', 'spending-limit', 'page-edited', 'approval-late', 'files-removed'
));
