-- What tells whoever runs the installation that a month's limit on AI use is near (src/core/postgres/ai-limit-warnings.ts,
-- docs/postgres-reports.md). On the month's own row, which each call locks as it ends: two that end together warn once.
-- `going`: the part of `held` that is of calls in progress, which may still give it back. The rest was used.
-- `near_of`: the limit, in tokens, that was told of at 80%. `short_of`: the one that was told of when a call didn't fit.
-- Neither is the limit there is now: nobody was told of this one. `seen_by`: who dismissed the last of the two.
ALTER TABLE ai_months
  ADD COLUMN going bigint NOT NULL DEFAULT 0 CHECK (going >= 0),
  ADD COLUMN near_of bigint,
  ADD COLUMN short_of bigint,
  ADD COLUMN seen_by text[] NOT NULL DEFAULT '{}';
ALTER TABLE ai_agent_months
  ADD COLUMN going bigint NOT NULL DEFAULT 0 CHECK (going >= 0),
  ADD COLUMN near_of bigint,
  ADD COLUMN short_of bigint,
  ADD COLUMN seen_by text[] NOT NULL DEFAULT '{}';
ALTER TABLE ai_person_months
  ADD COLUMN going bigint NOT NULL DEFAULT 0 CHECK (going >= 0),
  ADD COLUMN near_of bigint,
  ADD COLUMN short_of bigint,
  ADD COLUMN seen_by text[] NOT NULL DEFAULT '{}';
