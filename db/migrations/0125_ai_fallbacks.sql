-- An empty order is off. A replacement key has a new id and needs new consent.
CREATE TABLE ai_fallbacks (
  slot integer PRIMARY KEY CHECK (slot BETWEEN 1 AND 3),
  connection text REFERENCES ai_connections(id) ON DELETE CASCADE,
  account text REFERENCES ai_accounts(id) ON DELETE CASCADE,
  model text NOT NULL CHECK (model ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  CONSTRAINT ai_fallbacks_source CHECK ((connection IS NULL) <> (account IS NULL))
);

-- Keep attribution even when a receipt could not be written.
ALTER TABLE messages ADD COLUMN answer_model text;
