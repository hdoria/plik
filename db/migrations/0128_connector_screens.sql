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

-- What a card asked to change, once it ended and the card asked for something else: tool_approvals has one for each
-- reply, and a call to a service is kept whole, however it ended. By these a request that was already made is known when
-- it comes again. id, args and status: as they were there.
CREATE TABLE connector_screen_requests (
  id text PRIMARY KEY,
  reply_id text NOT NULL REFERENCES agent_replies(id) ON DELETE CASCADE,
  args jsonb NOT NULL,
  status text NOT NULL CHECK (status NOT IN ('pending', 'running')),
  created_at bigint NOT NULL,
  decided_at bigint NOT NULL
);
CREATE INDEX connector_screen_requests_by_reply ON connector_screen_requests (reply_id);
