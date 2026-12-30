# Following independent requests

Decision for #1310. Use the published work card from #1308 (`58a49e9a1c22fdc6e01aa4098c6172f32a0ec6f3`). Keep three outstanding replies per person and four running per installation. Keep one computer per person, as in [ADR 0016](adr/0016-computador-dos-agentes.md). Each reply keeps its own identity, time and tool budget, temporary computer and attachments. Opening a second reply does not share its computer or copy its files. Existing permissions and consent remain scoped to the original send.

Use an explicit direction to a reply ID. This is a text message in the reply's existing conversation and thread, with the same readers as the original where it is posted. Its text reaches only that reply's worker through this feature. Sending it neither calls more agents nor grants tools or access. This avoids guessing which request a message refers to. Keep the normal chat action for asking something new. Agent-to-agent delegation and the splitting of one message into named pieces require #166.

Migration 0119 follows the work-card migration on this base. Draft #1545 is an independent branch that may use the same number. Whoever integrates second must move that branch's pending migration after the last number on `main` and verify the upgrade before merging.

A direction has up to 1,000 characters and an attempt takes up to three. Pending replies read directions as they start. Running replies read them before their next provider round. The worker can discard a superseded provider answer while retaining completed lookups and their accounting. It establishes the latest direction again before publishing words, attachments, or a proposal. If a direction already sent to the provider is edited or removed, the worker drops the answer. A direction never restarts a tool invocation.

## Comparison with Tucano

Reference commit `cd641a3b7c57b8839011f94a5111fd8d7de05193`. Its `test/side-by-side.test.ts` covers direct requests made in a row and the lead's delegated requests. Its `runs.ts` anchors prompts to the request and sends a direction to a running reply. Its `work-subjects.ts` groups the lead's pieces by named subject.

- **Request and context.** PostgreSQL queues by request ID and agent ID. The request is the last turn from its send. Other requests by this person to this agent that were open when it was sent stay out of its automatic context. Earlier completed dialogue stays available under the chat's regular rules. A to-do started from the board keeps supplying its context to the conversation while it runs. The direction is an explicit user action, including before a pending reply starts.
- **Follow the work.** The authorized reply snapshot groups overlapping requests to the same agent into one card, with a request line, current state, stages and files. A short single request keeps its ordinary line. After a group finishes, its individual histories are available at their original messages. No estimated time of completion is shown.
- **Files.** Tucano uses separate subject folders for delegated work. PopOS isolates the computer by reply and stores each delivered file on its answer message. Two files with the same name have separate attachment IDs and bytes. The person must choose any earlier file they want to share again.
- **Stops and changes.** Stop targets one reply ID. Directing a reply uses the same identity and only text. It takes effect on the next provider round and does not restart a completed tool call. A server restart keeps pending directions with their messages. An already running call follows the existing interruption rule.
- **Limits.** Parallel work uses the existing PostgreSQL queue and computer allocation. Concurrent provider or runner capacity does not change any per-person limits. Natural-language routing of a direction through a lead or to delegated parts remains pending with #166.

The context chosen on the first read stays anchored to that request. Retrying a different, older request cannot change which messages a provider call was allowed to read. Edits to directions have the same size limit as their original send. A direction is omitted from generated conversation and thread summaries and from the agent's earlier-thread lookup. A generated private recap ends before the oldest open request, and a reply only uses a recap that existed when it was requested. A published answer remains part of the ordinary chat history.

The [work card in Chromium](images/pt/parallel-requests.png) is from the disposable server proof.
