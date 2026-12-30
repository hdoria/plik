# Handing over a result in chat

Decision for #1309, before implementation. Base `a08c3deba1aa1e975ace8d3cf55919d8faaf76b3` (#1517, migration 0117), over main `ba70fba6e145a14a1471f0ecf25ea56dbd62d900`. Reference Tucano `d373c53697e548b0a52243f72108ce4415e941f9`, especially `src/core/result-card.ts`, `src/shared/result.ts`, `test/result-card.test.ts` and `test/deliver-result-ui.test.tsx`.

The first integration base `06f322ddde70ea10e138790e03a9f9455d165185` includes main `2faeb674a`. The current base `58a49e9a1c22fdc6e01aa4098c6172f32a0ec6f3` includes main `37eb5b86a`. The wiki uses 0117, the work panel uses 0118, and the result uses 0119.

## What we can confirm

[Work stages](postgres-reply-work.md) record when a round starts. A billing receipt records whether a call was well formed. Neither confirms execution. Only the worker that received a completed run from the [computer](adr/0016-computador-dos-agentes.md) knows its outcome and which attachments it collected. Give the model references to that run and its images. Retain only the run number and success or failure, and the IDs of the pictures delivered. Never copy commands, arguments, code, stdout or stderr into history. A successful exit says only that the program finished successfully. It cannot attest to the meaning of a test. A lookup, proposal or file generation alone provides no test outcome.

## Comparison by rule

- Tucano's `deliver_result` is optional. Here it is a terminal answer with a summary, a reason for any gap, what the person still needs to do, and an optional page. As in `resultTone`, a failed step or an explicit gap cannot be green. A stopped handoff requires next steps. Plain conversation stays plain. Stopping the worker still cancels publication. No new messages, actions, grants or approvals are inferred from the card.
- Tucano resolves names across continuations and some delegations. Use only opaque references issued in this reply. A picture must be a real image attached here. Before and after must be distinct and ordered. Only the server can supply a step outcome. The existing checks on the answer, its sources, readers and request apply to the card in the same transaction.
- Tucano warns after an edit. PopOS must reject stale proof. Attachments are immutable snapshots. Reattaching even the same path issues a new ID. Accept only the latest run as a check and invalidate earlier after-images on a new file generation. A before-image may still illustrate the earlier state. An approved network run can only cite evidence from its own computer. A plain retry has no such evidence. No proof survives a restart of the attempt or a file lost at publication or removed later. A change on the ephemeral computer without reattachment cannot change the delivered bytes.
- Like Tucano, open only explicit HTTP(S) addresses without credentials, on a deliberate click. There is no proxy to a local service. Keep follow-up instructions as plain text. Opening the result never sends a message.
- Tucano puts the outcome in a notification. PopOS uses the [ordinary message push](postgres-push.md), with its unread, subscription, access and viewing checks, fixed localized wording and opaque destination. No title, proof, file name, link or next step goes to the lock screen.

## What the person sees

The answer and its attachments have the same readers. A delivery adds the outcome, any gap, next step and page to that answer. The requester's private work panel keeps its existing audience. The run number counts scripts within this attempt, including separate scripts in one round. It is independent of the panel's grouping of adjacent rounds. If there is no room for the files, withdraw their proof and page. Keep the next step, any gap and a stopped outcome. Deleting the request clears the card.

[Example in the web client](images/pt/reply-result.png)

## Checking the behavior

- `test/reply-result.test.ts` and `test/reply-result-ui.test.tsx` cover input, badges, before and after order, next steps and link safety.
- In the [disposable PostgreSQL proof](postgres-proof.md), `test/postgres-computer-use.test.ts` goes from a model call through the worker and computer connection to an authorized opening and history. It also covers a different reply, a replaced file, denied access, lost storage, rollback and deletion. `test/postgres-push.test.ts` decrypts the notification.
- `test/postgres-web-computers-ui.test.ts` uses the built server, Chromium and the Android store. The phone reads the files on the answer and downloads the exact image through its authenticated connection. The AI provider and computer boxes are fixtures. A real person still has to choose to send a file. The iOS decoder cases are in `mobile/ios/Core/Tests/TucanoCoreTests/RepliesTests.swift`.

### Verification before the channel notice update

- [Full verification for `070de64c3`](https://github.com/hdoria/popos/actions/runs/52650493546/job/162934320398) passed with 17,299 tests and 4,451 skips. The PostgreSQL jobs on that SHA found 32 assertions about tool availability. The follow-up tests distinguish lookups and proposals from the terminal delivery tool, including refusal, retry, and continuation.
- [PostgreSQL proof for `ea5919fb7`](https://github.com/hdoria/popos/actions/runs/52663777790) passed all five shards with 5,815 tests and 21 skips. The separate Chromium layout step passed 90 tests. These results apply to the SHA before integrating the channel notice update.
