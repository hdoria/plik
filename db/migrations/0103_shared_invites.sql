-- One link that lets several people in (src/core/postgres/shared-invites.ts, docs/adr/0020-link-de-convite-geral.md).
-- Apart from invites, which let in one person each: here one row serves many, and each of them proves an email first.
CREATE TABLE shared_invites (
  -- The hash of the link's code, which is shown once and kept nowhere.
  hash text PRIMARY KEY,
  -- What whoever joins may see, as in invites. null: everything a member sees.
  access jsonb,
  created_by text NOT NULL REFERENCES people (id),
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL CHECK (expires_at > created_at),
  -- How many people came in, counted in the transaction that lets each one in.
  joined integer NOT NULL DEFAULT 0 CHECK (joined >= 0 AND joined <= 100),
  closed_at bigint,
  closed_why text CHECK (closed_why IN ('maker', 'off', 'person-gone', 'replaced', 'restored')),
  CHECK ((closed_at IS NULL) = (closed_why IS NULL))
);
-- One at a time, whoever makes them.
CREATE UNIQUE INDEX shared_invites_one_open ON shared_invites ((closed_at IS NULL)) WHERE closed_at IS NULL;

-- The teams it puts whoever joins in, as invite_teams does.
CREATE TABLE shared_invite_teams (
  invite text NOT NULL REFERENCES shared_invites (hash) ON DELETE CASCADE,
  team_id text NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  PRIMARY KEY (invite, team_id)
);
CREATE INDEX shared_invite_teams_by_team ON shared_invite_teams (team_id);

-- The link a code was asked from: the code, and the address it proves, let someone new in only by that one.
ALTER TABLE email_codes ADD COLUMN shared_invite text REFERENCES shared_invites (hash) ON DELETE CASCADE;
