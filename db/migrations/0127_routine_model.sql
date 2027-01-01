-- A routine's own model (docs/postgres-routines.md, "A model of its own"). None: it runs with its agent's, as every one
-- did until here. Only the model: whose account or key pays is always the agent's.
ALTER TABLE routines ADD COLUMN ai_model text
  CONSTRAINT routines_ai_model_check CHECK (ai_model ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$');

-- A run whose model can't be used with what its agent answers through now says so, and calls nothing.
ALTER TABLE agent_replies DROP CONSTRAINT agent_replies_reason_check;
ALTER TABLE agent_replies ADD CONSTRAINT agent_replies_reason_check CHECK (reason IN (
  'not-configured', 'timeout', 'rate-limited', 'unavailable', 'rejected', 'refusal', 'incomplete', 'empty', 'network',
  'interrupted', 'revoked', 'provider-unavailable', 'files-unsupported', 'signed-out', 'plan-limit', 'program-missing',
  'account-managed', 'account-private', 'spending-limit', 'page-edited', 'approval-late', 'files-removed',
  'model-unavailable'
));
