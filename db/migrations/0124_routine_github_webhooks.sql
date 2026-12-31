ALTER TABLE messages ADD COLUMN routine_webhook boolean NOT NULL DEFAULT false;

CREATE TABLE routine_github_hooks (
  routine_id text PRIMARY KEY REFERENCES routines(id) ON DELETE CASCADE,
  id text NOT NULL UNIQUE,
  repository text NOT NULL,
  revision integer NOT NULL,
  secret text NOT NULL
);

CREATE TABLE routine_github_deliveries (
  routine_id text NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  delivery_id text NOT NULL,
  digest text NOT NULL,
  conversation_id text NOT NULL,
  generation text NOT NULL,
  at bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('accepted', 'ignored')),
  request_id text UNIQUE REFERENCES messages(id) ON DELETE SET NULL,
  event text,
  PRIMARY KEY (routine_id, delivery_id),
  UNIQUE (routine_id, digest)
);

CREATE INDEX routine_github_deliveries_expiry ON routine_github_deliveries (at);
CREATE INDEX routine_github_deliveries_recent ON routine_github_deliveries (routine_id, at DESC);
