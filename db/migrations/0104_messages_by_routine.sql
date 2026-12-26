-- The requests of one routine in each conversation it ran in, for the last ones its card draws
-- (src/core/postgres/routine-history.ts). messages_routine_asks (0003) has them by conversation, without the routine: to
-- find the last ones of a routine that runs once a month, next to one that runs every hour, it reads thousands of others.
CREATE INDEX messages_by_routine ON messages (author_id, conversation_id, at, seq) WHERE author_kind = 'routine';
