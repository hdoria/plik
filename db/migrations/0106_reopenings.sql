-- What began before a suspension stays refused once the account is open again (docs/postgres-suspension.md), also when
-- the server's clock was set back meanwhile: reactivations are numbered, across the installation, in the order they
-- commit. A request or a code keeps how many there were when it was made.

ALTER TABLE people ADD COLUMN reopening bigint NOT NULL DEFAULT 0 CHECK (reopening >= 0);
-- A code from before this says no number, which reads as 0: it still opens an account nobody ever suspended, and no
-- other.
UPDATE people SET reopening = 1 WHERE reactivated_at IS NOT NULL;

ALTER TABLE email_codes ADD COLUMN reopenings bigint NOT NULL DEFAULT 0 CHECK (reopenings >= 0);
