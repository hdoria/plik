-- When an agents' computer was first seen with a way out to the internet (src/core/postgres/runner-internet.ts,
-- docs/agent-computers.md). One that was seen with it and has none is told of, also after the server and the computer
-- started again. null: not seen with it, as the ones from before this. Nothing is said of those.
ALTER TABLE runners ADD COLUMN network_seen_at bigint;
