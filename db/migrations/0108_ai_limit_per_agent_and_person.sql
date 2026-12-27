-- The month's limit for each agent and each person, and what each used (src/core/postgres/ai-limit.ts,
-- docs/postgres-reports.md). In tokens, as the installation's (0070), which holds all the same. No row in a limit's
-- table: that agent or person has none.
CREATE TABLE ai_agent_limits (
  agent_id text PRIMARY KEY REFERENCES agents (id) ON DELETE CASCADE,
  tokens bigint NOT NULL CHECK (tokens >= 0)
);
CREATE TABLE ai_person_limits (
  person_id text PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
  tokens bigint NOT NULL CHECK (tokens >= 0)
);

-- One row per month for each, with a limit or without. It points at no conversation, so what was used stays when one is
-- deleted. A purge takes the person's rows, here and above; the installation's month keeps what they used.
CREATE TABLE ai_agent_months (
  month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  agent_id text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  tokens bigint NOT NULL CHECK (tokens >= 0),
  held bigint NOT NULL DEFAULT 0 CHECK (held >= 0),
  PRIMARY KEY (agent_id, month)
);
CREATE TABLE ai_person_months (
  month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  person_id text NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  tokens bigint NOT NULL CHECK (tokens >= 0),
  held bigint NOT NULL DEFAULT 0 CHECK (held >= 0),
  PRIMARY KEY (person_id, month)
);

-- From the counts there are, as 0070 did for the installation. Those say nothing of a conversation deleted since or of a
-- call that ended without a count, nor of which agent wrote a summary or spoke in a call: those are only in the person's.
INSERT INTO ai_agent_months (month, agent_id, tokens)
SELECT to_char(to_timestamp(r.finished_at / 1000.0), 'YYYY-MM'), r.agent_id, sum(x.tokens)
  FROM reply_receipts x JOIN agent_replies r ON r.id = x.reply_id
 WHERE r.finished_at IS NOT NULL AND x.tokens IS NOT NULL
 GROUP BY 1, 2;
INSERT INTO ai_person_months (month, person_id, tokens)
SELECT to_char(to_timestamp(used.at / 1000.0), 'YYYY-MM'), p.id, sum(used.tokens)
  FROM (
    SELECT r.requested_by AS person_id, x.tokens, r.finished_at AS at FROM reply_receipts x JOIN agent_replies r ON r.id = x.reply_id
    UNION ALL
    SELECT person_id, tokens, at FROM ai_usage
  ) used JOIN people p ON p.id = used.person_id AND p.purged_at IS NULL
 WHERE used.at IS NOT NULL AND used.tokens IS NOT NULL
 GROUP BY 1, 2;

-- Whose limit ended a reply as `spending-limit`, when it wasn't the installation's.
ALTER TABLE agent_replies ADD COLUMN limit_of text CONSTRAINT agent_replies_limit_of_check CHECK (limit_of IN ('agent', 'person'));
