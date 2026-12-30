# Handing over a result in chat

Decision for #1309, before implementation. Base `a08c3deba1aa1e975ace8d3cf55919d8faaf76b3` (#1517, migration 0117), over main `ba70fba6e145a14a1471f0ecf25ea56dbd62d900`. Reference Tucano `d373c53697e548b0a52243f72108ce4415e941f9`, especially `src/core/result-card.ts`, `src/shared/result.ts`, `test/result-card.test.ts` and `test/deliver-result-ui.test.tsx`.

## What we can confirm

[Work stages](postgres-reply-work.md) record when a round starts. A billing receipt records whether a call was well formed. Neither confirms execution. Only the worker that received a completed run from the [computer](adr/0016-computador-dos-agentes.md) knows its outcome and which attachments it collected. Give the model references to that run and its images. Retain only the run number and success or failure, and the IDs of the pictures delivered. Never copy commands, arguments, code, stdout or stderr into history. A successful exit says only that the program finished successfully. It cannot attest to the meaning of a test. A lookup, proposal or file generation alone provides no test outcome.

## Comparison by rule

- Tucano's `deliver_result` is optional. Here it is a terminal answer with a summary, a reason for any gap, what the person still needs to do, and an optional page. As in `resultTone`, a failed step or an explicit gap cannot be green. A stopped handoff requires next steps. Plain conversation stays plain. Stopping the worker still cancels publication. No new messages, actions, grants or approvals are inferred from the card.
- Tucano resolves names across continuations and some delegations. Use only opaque references issued in this reply. A picture must be a real image attached here. Before and after must be distinct and ordered. Only the server can supply a step outcome. The existing checks on the answer, its sources, readers and request apply to the card in the same transaction.
- Tucano warns after an edit. PopOS must reject stale proof. Attachments are immutable snapshots. Reattaching even the same path issues a new ID. Accept only the latest run as a check and invalidate earlier after-images on a new file generation. A before-image may still illustrate the earlier state. No proof survives a restart of the attempt or a file lost at publication or removed later. A change on the ephemeral computer without reattachment cannot change the delivered bytes.
- Like Tucano, open only explicit HTTP(S) addresses without credentials, on a deliberate click. There is no proxy to a local service. Keep follow-up instructions as plain text. Opening the result never sends a message.
- Tucano puts the outcome in a notification. PopOS uses the [ordinary message push](postgres-push.md), with its unread, subscription, access and viewing checks, fixed localized wording and opaque destination. No title, proof, file name, link or next step goes to the lock screen.
