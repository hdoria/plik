-- No row, no automatic reading. Deleting a grant also cancels a response in flight.
CREATE TABLE wiki_captures (
  conversation_id text PRIMARY KEY REFERENCES conversations (id) ON DELETE CASCADE,
  authorized_by text NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  retry_at bigint NOT NULL DEFAULT 0
);

-- References only. A dispatched batch keeps its own identity through a crash or a lost answer.
CREATE TABLE wiki_readings (
  message_id text PRIMARY KEY REFERENCES messages (id) ON DELETE CASCADE,
  conversation_id text NOT NULL REFERENCES wiki_captures (conversation_id) ON DELETE CASCADE,
  queued_at bigint NOT NULL,
  batch text,
  dispatched boolean NOT NULL DEFAULT false,
  retried boolean NOT NULL DEFAULT false
);
CREATE INDEX wiki_readings_by_channel ON wiki_readings (conversation_id, batch, queued_at);
