-- A tool of a connected service may come with an interface of its own, a form or a diagram (MCP Apps, docs/adr/0011),
-- which opens in a card of the conversation (src/core/postgres/connector-screens.ts).

-- When an administrator let a service's interfaces open. NULL: none of them does. Given again, it is another time, and
-- the cards of before stay closed.
ALTER TABLE connectors ADD COLUMN screens_at bigint;

-- screen: where the service keeps the interface of this tool. audience: who may call the tool, the agent, its
-- interface or both.
ALTER TABLE connector_tools
  ADD COLUMN screen text CHECK (screen ~ '^ui://[!-~]+$' AND length(screen) <= 300),
  ADD COLUMN audience text NOT NULL DEFAULT 'both' CHECK (audience IN ('both', 'model', 'app'));

-- The interface an answer came with, for whoever asked: the reading that was made, and under which access. What the
-- service answered is not kept: opening the card reads it again.
CREATE TABLE connector_screens (
  reply_id text PRIMARY KEY REFERENCES agent_replies(id) ON DELETE CASCADE,
  connector_id text NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
  tool text NOT NULL CHECK (length(tool) BETWEEN 1 AND 128),
  args jsonb NOT NULL,
  granted_at bigint NOT NULL,
  signed_in_at bigint NOT NULL,
  screens_at bigint NOT NULL
);
CREATE INDEX connector_screens_by_connector ON connector_screens (connector_id);
