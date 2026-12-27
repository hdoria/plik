-- Files already in the conversation that the person chose for the agents a message calls (src/core/postgres/chosen-files.ts,
-- docs/postgres-agents.md, "A file already in the conversation"). `chosen_from`: the message each came with, in the same
-- order, which tells whether everyone still reads it once the file itself is gone. None: only the files of the message, if
-- the person shared those (0010, 0094).
ALTER TABLE agent_replies ADD COLUMN chosen_files text[];
ALTER TABLE agent_replies ADD COLUMN chosen_from text[];
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_chosen_check CHECK (
  (chosen_files IS NULL AND chosen_from IS NULL)
  OR (chosen_files IS NOT NULL AND chosen_from IS NOT NULL AND cardinality(chosen_files) BETWEEN 1 AND 6
      AND cardinality(chosen_from) = cardinality(chosen_files))
);

-- As with the files of the message, a new attempt carries none, but for the one that starts again with the internet (0105).
ALTER TABLE agent_replies DROP CONSTRAINT agent_replies_sharing_check;
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_sharing_check CHECK (
  parent_reply_id IS NULL OR ((uses_network OR (NOT shares_files AND chosen_files IS NULL)) AND NOT shares_personal_docs)
);
