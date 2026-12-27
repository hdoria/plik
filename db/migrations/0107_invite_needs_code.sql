-- Whether an invite was made asking for the code sent to its address (docs/adr/0013-entrada-por-e-mail.md): it goes on
-- asking, also once the server sends no email. null: made before this. The server says it of the ones still open as it
-- starts, since only it knows whether it sends email (src/core/postgres/invite-birth.ts).
ALTER TABLE invites ADD COLUMN needs_code boolean;
