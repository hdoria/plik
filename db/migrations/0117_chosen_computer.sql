-- A change request names the destination the person saw. A later connection
-- must never turn an inline request into a grant to a runner. Older sends and
-- the ordinary file picker did not specify a destination.
ALTER TABLE agent_replies ADD COLUMN chosen_computer boolean;
