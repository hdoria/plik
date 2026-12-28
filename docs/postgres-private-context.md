# Personal notes and private chat summaries

Open Knowledge to keep a note for your own use. A note can help with later replies from any agent you talk to privately. A summary belongs to one private conversation with one agent. The browser and desktop use the same server and show these limits beside the controls.

## What reaches the model

With a service configured, the server sends the recent conversation to OpenAI. For top-level messages in an agent DM, it can include the saved summary and the person's recent notes. The server sends this background as user material. The [agent's instructions](postgres-agents.md#what-leaves-the-server) stay separate.

The recent exchange takes priority within the 12,000-character context limit. What the agent [keeps of that conversation](postgres-agent-memories.md) goes next, and then the summary, if the whole of it fits. Notes follow in order of confirmation, newest first, up to 8,000 characters and whatever space remains. A note older than 60 days needs confirmation before it can appear again. Forgetting a note excludes it from later requests. It cannot retract text already sent to a provider or quoted in a message.

If the active notes exceed the 8,000-character note budget, an agent can search the remaining notes by keyword in a top-level DM. The server ranks them locally and sends up to 5 complete matches with at most 8,000 characters of text in all. It sends no note IDs. The search covers only notes beyond that budget. A shorter conversation budget can still leave out a note from the recent set.

Only the first service round can request this search. After a search the service can only answer. Threads, channels, routines and new attempts never offer it. If the person edits or forgets a returned note before publication, the server drops the answer. A usage receipt records the operation name without the query or text.

Channel messages, conversations between people and replies within a thread get no notes and no summary of anyone's. Uploading a document to [Documents](postgres-documents.md) does not add it to a prompt.

## Notes

The session identifies the owner. Only that person can read a note, change it, confirm it, forget it or permanently delete a forgotten note. An administrator has no extra access. Forgotten notes still count towards the per-person limits of 200 notes and 100,000 characters. Each note can hold up to 5,000 characters.

The server serializes changes for each person and sends events only to that person's pages after commit. A dispatch reads current notes under a shared row lock. A removal from the installation clears the person's notes and private summaries in the removal transaction.

### Saving a note again after a lost answer

`addMemory` takes a `clientId`, the id that the page or the app gives each request, with up to 100 visible characters. The same request sent again with the same id makes no other note, also when both arrive together. The receipt stays in `made_receipts` for 7 days ([made-once.ts](../src/core/postgres/made-once.ts)), with a digest of what was sent and not its words.

- The server checks first that the person still has access, then the receipt, and only then the limits. Whoever filled the last place gets their note.
- The note comes as it is now. One changed meanwhile keeps the new words, and one forgotten stays forgotten. The person's pages are told of it again, so the one that asked shows it even if it missed the first event. Nothing else is read again.
- The same id with other words is refused.
- A note deleted meanwhile doesn't come back. The refusal has the code `not-found`, and what the page or the app sends next is another request.
- A request that failed leaves no receipt.
- Without a `clientId`, each request makes a note. The SQLite core doesn't use the field.

The page and the apps send the same id when the person writes the same words again before the first request was confirmed. The words stay in the field until then. The page forgets the id when it is reloaded, the app when it closes, and both when the person signs out. Once a note was confirmed, writing the same words again makes another. The same words sent while the first request is on its way don't go up: both hear its answer.

## Summaries

Edit the summary to save it without calling a model. Summarize now sends the text of up to 12 recent top-level messages in that DM, within the same character limit. The request has no tools, attachments or personal notes. The server allows one generation per person at a time. Someone else can generate a summary in a separate DM while the first request is running.

The server rechecks access when saving the answer. A manual edit made in the meantime wins. A summary can hold up to 20,000 characters, so a long saved summary can be available for reading without fitting in an agent request.

## Checks

Migration `0019_private_context.sql` adds the notes table and the summary fields. Migration `0051_memory_search.sql` permits the search operation in reply receipts. Run the following on disposable installations with a built server, Docker and Playwright Chromium. The tests use a simulated service.

```sh
npm run build
POSTGRES_PROOF=1 npx --no-install vitest run test/postgres-private-context.test.ts test/postgres-memory-made-once.test.ts test/postgres-agent-knowledge.test.ts test/memory-search.test.ts test/postgres-web-board-ui.test.ts --maxWorkers=1
```
