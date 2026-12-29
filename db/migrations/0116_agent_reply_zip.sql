-- Consent to send the listing and contents of ZIP attachments is separate from
-- that for documents. Older messages never granted it.
ALTER TABLE agent_replies ADD COLUMN shares_zip boolean NOT NULL DEFAULT false;
