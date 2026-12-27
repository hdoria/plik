-- What tells whoever runs the installation that the team's room for files is nearly full
-- (src/core/postgres/attachment-room-near.ts, docs/server.md, "When it is nearly full"). At most one row: there while the
-- rise it was told of lasts. `room`: how much there was for the team then, in bytes. `seen_by`: who dismissed it.
CREATE TABLE attachment_room_near (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  since bigint NOT NULL,
  room bigint NOT NULL CHECK (room > 0),
  seen_by text[] NOT NULL DEFAULT '{}'
);
