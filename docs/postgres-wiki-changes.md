# Wiki change packages on PostgreSQL

The installation shares one [wiki](postgres-wiki.md). A proposal describes edits for the team to review. It leaves the published pages, search results, agent reads and page history alone until the owner or an administrator accepts it. Every present person can open a proposal. The server reads the person's current role from the database under the shared administration lock before a decision.

## Proposing a package

Ingestion uses `proposeWikiChange(db, actorId, { ops, reason?, source? }, now)` from `src/core/postgres/wiki-changes.ts` after verifying the signed-in person and taking `WIKI_LOCK` in the same transaction. The source must match the id, title and file of a shared source still in the installation. The server supplies the author. `PostgresWikiChanges.propose` opens its own transaction for a caller outside ingestion. There is no RPC to submit arbitrary operations.

One package holds 1 to 32 operations. Their combined text, including both sides of replacements, is limited to 1,000,000 characters. A reason may contain up to 2,000 characters. The server checks the operations, the normalized titles, the passages and the resulting page sizes when storing the proposal and again on approval.

- `create` needs a free title and text. It may supply the page kind.
- `append` adds text to an existing page. A named section receives the text before the next heading of the same or higher level. A missing section gets a level-two heading.
- `replace` swaps the first exact occurrence of a nonblank passage. The replacement is literal. An explicit empty replacement removes that passage.

Several operations on the same page run in order and produce one version. Alternate spellings share a page key. An edit preserves the title, kind and metadata. Each version records the person who approved the change.

## Reviewing and deciding

| RPC | Result |
| --- | --- |
| `wikiChanges({ state? })` | Up to 200 packages, newest first, optionally filtered by state. |
| `wikiChange({ id })` | One package or `null`. |
| `wikiApplyChange({ id })` | The package after approval, or `conflict` if a page moved on. |
| `wikiRefuseChange({ id })` | Marks a pending or conflicting proposal as refused. |
| `wikiApplyWaiting({ ids })` | Approves exactly the displayed pending packages, oldest first, and returns `{ applied, left }`. |
| `wikiUndoChange({ id })` | Reverses an applied package if every affected page is still at the version written by that package. |

Migration `0031_wiki_changes.sql` stores the original page hashes, including a null base for each new page. Approval compares every base under the same lock that serializes manual saves. A newly occupied title also counts as a conflict. Either all the edits land with their history and decision, or none do.

Approval requires the ids of the 1 to 200 pending proposals visible in the panel. Conflicts are excluded. Under the wiki lock, the server compares these ids with the newest 200 pending proposals, using the same order as the list. Missing, duplicate or stale ids cause a refusal before any edits. If another proposal arrives or someone else decides a visible proposal first, review the updated list before approving again. Older proposals outside the window stay pending.

Batch approval can build on earlier changes made in the same transaction against the same original page. A human edit since proposal keeps the package in conflict. If a replacement no longer fits or a page limit is reached, the server rolls back that package to its savepoint and counts it in `left`. A database failure rolls back the entire call. The server sends one `wiki` event after a committed change and none for a repeated decision or failed call.

Two administrators may have the same proposal open. Whoever decides second changes nothing, and no event comes for that. So the page reads the lists again after each decision, and says that the proposal was already decided, and how. `wikiRefuseChange` answers nothing, whether it did anything or not, so the page asks for the proposal right after it. With no answer to one of the two calls, it says only that the change wasn't confirmed. If what stands is what they asked for, as when both approve, nothing more is said. The phone apps say that it was already decided, but not how.

Undo checks the latest version ids before writing. This also protects a page that someone deleted and recreated with identical text. A reversal writes a new version restoring the previous body or deleting a page the package created. The original versions stay in history. Removing a source refuses its pending and conflicting proposals in the deletion transaction. Applied packages retain their versions and can still be undone.

## Who is told

A proposal waits for the owner and the administrators, and until one of them decides, agents read the old page. So it is brought to them:

- **For you.** Everyone who may decide sees the proposals that wait, also the one who asked for them, and they count in the number beside **For you**. The 5 newest are listed, each with up to 3 page titles, the title of its source and when it was made, and a link leads to the others in the wiki. One in conflict is still there, and says that a page changed since: it waits to be refused or suggested again. It leaves the list of all of them once someone approves or refuses it, or removes its source.
- **With the app closed.** Everyone who may decide, but for the one who asked, gets [a notice](postgres-push.md#proposta-de-mudança-da-wiki) on the devices that ask for them. Nobody asks for what a channel's [automatic reading](postgres-wiki.md#automatic-proposals-from-a-channel) proposes, so whoever enabled it there is told too. No field of the proposal says which of the two it is: whoever writes it tells `push.proposed`.
- **Its own address.** `#/wiki/change/<id>` opens the wiki on the proposals that wait, with that one on top. If it was already decided, the others are there, without an error.

`inbox` answers `wiki: { total, newest }` to whoever decides (`src/core/postgres/wiki-waiting.ts`), read with their role in the same transaction. Anyone else gets no such field, not even empty. It never carries what a proposal writes, its reason or who asked for it. After each call that changes what waits, the server sends `inbox` to the owner and the administrators alone. The `wiki` event, which goes to everyone at each change of a page, doesn't read it again.

The phone apps show the same in **Needs you**, on Today and in its whole list: one card with them all, after the questions, which hold an agent until they are answered. Each of them counts in the number. A touch opens a proposal and decides nothing, and if somebody decided it first, the ones that still wait are there in its place. Someone who stops being an administrator, or whose access ends, no longer sees it there. In the wiki, **Waiting** lists the ones in conflict too, which can only be discarded there. A decision that gets no answer, from the list or from the proposal itself, is followed by a new reading of that proposal: decided, it leaves the list, and otherwise it stays with the reason.

## Who only reads them

On the phone apps, **Changes** in the wiki shows its three lists to everyone, and each proposal opens whole. Only the owner and the administrators can swipe a line to **Apply**, **Discard**, **Undo** or **Redo** it, and only they have **Apply** and **Discard** on a proposal that waits. For everyone else, the list and that proposal say that only admins decide the wiki's changes, and the wiki says how many wait for approval, not for their approval. Someone who stops being an administrator with one of these screens open, or whose access ends, loses the actions at once and reads why, and a tap that was on its way asks nothing of the server.

The page differs: it lists them only for who decides, and tells the others that an administrator does. The phones keep the list for everyone because the server lets every present person read a proposal, and whoever turns on the reading of a channel is told so. Without the list, whoever isn't an administrator would lose something they already read there.

## Verification

Run `npx vitest run test/postgres-wiki-changes-rules.test.ts` for operation validation, canonical keys, literal replacements and RPC arguments. With Docker available, `POSTGRES_PROOF=1 npx vitest run test/postgres-wiki-changes.test.ts test/postgres-drizzle-schema.test.ts` exercises the stores, access changes, transaction rollback, simultaneous approvals, conflict handling, source deletion, undo, installation isolation, the migrated schema and what waits **For you**. `test/postgres-push.test.ts` has the notices, and `test/wiki-waiting-ui.test.tsx` the page.

The phone apps have the same cases in `WikiWaiting.test.ts`, in the core and the screens of `mobile/android`, and in `WikiWaitingTests.swift`, in the core of `mobile/ios`.
