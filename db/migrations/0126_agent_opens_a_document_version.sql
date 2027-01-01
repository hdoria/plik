-- Versions of files of Documents that the person chose for the agents a message calls (src/core/postgres/chosen-documents.ts,
-- docs/postgres-agents.md, "A file of Documents"): a list of {id, version, current}, where `current` is the version the file
-- was at when they chose. Ids and numbers only, never a name or a byte. They outlive the file, and then nothing goes. A new
-- attempt carries none, nor does one with the internet (0105).
ALTER TABLE agent_replies ADD COLUMN chosen_documents jsonb;
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_documents_check CHECK (
  chosen_documents IS NULL
  OR (parent_reply_id IS NULL AND NOT uses_network AND jsonb_typeof(chosen_documents) = 'array'
      AND jsonb_array_length(chosen_documents) BETWEEN 1 AND 6)
);

-- It ended because one of them got a new version before it went, which whoever asked is told.
ALTER TABLE agent_replies ADD COLUMN documents_changed boolean NOT NULL DEFAULT false;
