-- A chat message directed at one attempt. Preserve the marker even when the
-- attempt goes away, so its words never turn into an ordinary prompt.
ALTER TABLE messages ADD COLUMN steer_reply_id text;
CREATE INDEX messages_by_steered_reply ON messages (steer_reply_id, seq)
  WHERE steer_reply_id IS NOT NULL;
