-- Where each agent's desktop keeps its files, and which copy of them counts (src/core/postgres/desk-homes.ts,
-- docs/adr/0021, "Em qual executor ela mora"). The files themselves are only on that runner. No row: it never had any.
-- runner_id: no reference, because the files stay on the machine of a runner that was removed.
-- counts_*: the copy the desktop begins with. None: it begins empty.
-- last_n: the greatest number given or seen. unsure: the database came from a backup, so all of this may be old.
CREATE TABLE desk_homes (
  agent_id text PRIMARY KEY REFERENCES agents (id) ON DELETE CASCADE,
  runner_id text NOT NULL,
  counts_id text,
  counts_n bigint,
  last_n bigint NOT NULL DEFAULT 0 CHECK (last_n >= 0),
  unsure boolean NOT NULL DEFAULT false,
  CONSTRAINT desk_homes_counts_check CHECK ((counts_id IS NULL) = (counts_n IS NULL) AND (counts_n IS NULL OR counts_n BETWEEN 1 AND last_n))
);

-- Every mark a runner was given since the copy that counts, before it is given: a copy with one of them is the
-- installation's, also when nobody heard that it was made.
CREATE TABLE desk_marks (
  id text PRIMARY KEY,
  agent_id text NOT NULL REFERENCES desk_homes (agent_id) ON DELETE CASCADE,
  n bigint NOT NULL CHECK (n >= 1),
  CONSTRAINT desk_marks_agent_id_n_key UNIQUE (agent_id, n)
);

-- The copies somebody had erased, until their runner says they are gone. ids: only these, so one that nobody asked to
-- erase is never lost. None: one so damaged that it doesn't say which it is. No reference to the agent, who may be gone by then.
CREATE TABLE desk_erasures (
  agent_id text NOT NULL,
  runner_id text NOT NULL,
  ids text[] NOT NULL,
  asked_at bigint NOT NULL,
  PRIMARY KEY (runner_id, agent_id)
);
