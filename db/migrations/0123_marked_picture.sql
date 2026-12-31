-- An ordinary send can also share one earlier file and attach a picture.
-- Only a marked copy identifies a renamed answer as the next version.
ALTER TABLE agent_replies ADD COLUMN marked_picture boolean NOT NULL DEFAULT false;
