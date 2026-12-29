-- Only inactive texts are kept here. The selected slot is NULL and messages.text
-- remains the one source for reading, search and summaries.
ALTER TABLE messages
  ADD COLUMN version_n integer,
  ADD COLUMN version_texts text[],
  ADD COLUMN version_handles boolean[],
  ADD COLUMN saved_answer text;

-- NULL is the selected version, also for unversioned messages and new attempts.
-- Zero marks an erased version, so in-flight calls can still detect its removal.
ALTER TABLE agent_replies ADD COLUMN stored_version integer;
DROP INDEX agent_replies_first_attempt;
CREATE UNIQUE INDEX agent_replies_first_attempt ON agent_replies (request_id, agent_id)
  WHERE parent_reply_id IS NULL AND stored_version IS NULL;
