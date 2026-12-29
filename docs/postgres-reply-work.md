# Following a request in chat

Decision for #1308 on base `aa063117791ac3e27f106e1ee0b1d4427e69e193`. Use the existing reply queue and the requester's authorized reply list. A card is a view of a request, never a new job. Preserve the computer policy in [ADR 0016](adr/0016-computador-dos-agentes.md). Record only the start time and categories of a round. Keep service names live only. Never put tool arguments, commands, code, stdout, stderr, or model text in this history. Files and images come from the existing answer attachments. No new grant, consent or execution path follows from opening a card.

The open #142 has enough of the queue in place to use its real rounds, limits and cancellation. Approvals still follow their existing proposal-specific rules. This change does not implement general resumption of an approved step.

Migrations must be consecutive. On this base the next number is 0117. Drafts #1474, #1478 and #1501 also start at 0117. Before integration, fetch main and move only this branch's unpublished migration to its next free number if another draft lands first. Test on a fresh installation and an upgrade. Never change a migration already on main.
