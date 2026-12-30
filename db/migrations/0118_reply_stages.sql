-- One entry per tool round. Only its start time and categories, never the calls or their results.
ALTER TABLE agent_replies ADD COLUMN work_stages jsonb;
