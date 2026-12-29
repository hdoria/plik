-- One shared mark on the first message. Replies keep their own history.
ALTER TABLE messages ADD COLUMN thread_archived_at bigint,
    ADD CONSTRAINT messages_thread_archive CHECK (thread_archived_at IS NULL OR thread_id IS NULL);

-- Order a new attempt after an archive without changing when its approval expires.
ALTER TABLE agent_replies ADD COLUMN thread_archive_order bigint;
