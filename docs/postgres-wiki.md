# The team wiki on PostgreSQL

On an installation whose data lives in PostgreSQL, the wiki is one set of linked pages that the whole team shares. Everyone signed in to the installation reads and writes the same pages. `PostgresWiki` in `src/core/postgres/wiki.ts` holds the rules. The checks that need no database are in `src/core/postgres/wiki-rules.ts`. `serveWiki` in `src/server/postgres-wiki.ts` registers the methods on the chat's pages. The contract is the SQLite one: `WikiPage`, `WikiPageInfo`, `WikiHit` and `WikiVersion` in `src/shared/types.ts`, and the methods in `src/shared/rpc.ts`. The tables are `wiki_pages` and `wiki_versions` (migration `0022_team_wiki.sql`), described for Drizzle in `src/core/postgres/wiki-schema.ts`.

## What it covers

| Method | What it does on PostgreSQL |
| --- | --- |
| `wiki()` | The pages, kinds, links, last 30 log entries, last 12 changes and counts of proposals, open findings and sources. |
| `wikiPage({ title })` | One page, found by any spelling of its title, or `null`. |
| `wikiSearch({ q })` | Up to 20 pages that contain the words, with a snippet of each. |
| `wikiSave({ title, body, kind?, expectedHash?, rename? })` | Creates or changes a page, and can rename it. |
| `wikiRemove({ title, expectedHash? })` | Deletes a page. Its history stays. |
| `wikiHistory({ title })` | The last 100 versions of a page, newest first, including renames and deletion. |
| `wikiRestore({ id, expectedHash? })` | Puts an earlier version's text back as a new edit. |

See [sources](postgres-wiki-sources.md), [change proposals](postgres-wiki-changes.md) and [review](postgres-wiki-review.md) for migrations 0030 through 0033 and 0050. A manager can enable [wiki reading](postgres-agents.md#reading-the-wiki-and-documents) for an agent. Agents with this permission can read pages, including approved edits based on a document. They can also [propose a page](postgres-agents.md#a-page-of-the-wiki), new or changed, which is saved only when the person who asked approves it. The permission grants no access to source files. Anyone on the team can import the text of a public HTTP or HTTPS page as a source. The server leaves held pages, directory selection, Obsidian import and Git out of its method list.

## Automatic proposals from a channel

Every channel starts with automatic reading off. On the web or desktop, the owner or an administrator can choose **Enable automatic wiki proposals** above the message field and confirm the audience, the provider and the cost. Everyone reading that channel sees a notice by the field, including in threads, in both layouts and on Android and iPhone. The server sends `wikiCapture: true` in the opening and the channel event to each reader. An old client that ignores this field cannot show the notice. Update the clients before enabling it. Administration is available on web and desktop.

`setWikiCapture({ conversationId, on })` checks the administrator and channel under the same locks as a write. Only an open channel all members and pending invitees can read qualifies. The [message visibility rules](postgres-wiki-sources.md) apply again to each new send, before dispatch and before the proposal. Disabling, closing or archiving the channel, suspending, removing or demoting the administrator or restoring a backup cancels outstanding work. The provider may already have received the text. See [the decision](adr/0022-propostas-automaticas-da-wiki.md).

Migration [0117](../db/migrations/0117_wiki_capture.sql) stores the grant and the identifiers of new messages in their sending transactions. Every second a single worker looks for a channel with 12 messages waiting or 10 minutes since its last message. It drops messages older than the current history boundary before recounting the queue and takes the oldest 12 eligible messages in send order. Arrivals during a call form a separate batch. Deleted text, system messages, routines, failed answers, names and files are excluded. At most 12,000 characters of text divided among the messages and 4,000 of writing instructions go to the default service. It can decline with `SKIP`. There are no tools. The administrator who authorized reading and the installation both pay from their monthly token limits. Calls are listed under **Wiki** in usage reports. An owner-only subscription cannot answer for the channel.

The server proposes creating or appending to a page named for the channel. If another proposal is waiting on that page or the new text would exceed its size limit, the new proposal uses a free numbered title. It saves no chat excerpt as a source. The [review queue](postgres-wiki-changes.md) and the inbox receive a proposal only after commit. If a message, the grant, instructions, access or target page changed during the call, the answer is discarded. Any usage already incurred still counts.

### Restarts

An ordinary stop waits for the current read within the server's shutdown deadline. A restart keeps the original wait and releases any batch interrupted before dispatch. A completed proposal and the removal of its message identifiers commit together. When no service is available or a limit blocks dispatch, the channel waits ten minutes before checking again. An expressly unbilled failure can be retried once. A timeout or crash after dispatch and before commit leaves the batch marked as dispatched. There is no provider receipt lookup to distinguish a lost answer from a completed request. The server keeps those references out of automatic retries to avoid a duplicate charge. Turning off the grant removes them.

### Comparison with Tucano

The reference is [a5c7de445](https://github.com/eduwxyz/tucano/commit/a5c7de445176a76e8cde8dcd8b7e55cb4021b249), including `src/core/wiki-curator.ts`, `src/core/wiki.ts` and `test/wiki-curator.test.ts`.

| Rule | Tucano | PostgreSQL |
| --- | --- | --- |
| Permission and notice | Capture unless disabled, with feedback after saving | Explicit per-channel grant and live notice before writing |
| Audience | Excludes closed channels and team DMs | Also excludes solo DMs, restricted open channels and old history |
| When to read | After replies, ten minutes quiet or twelve messages. Explicit requests shorten the wait to twenty seconds | Both ordinary triggers apply to human conversation too. Chat wording never changes authorization or timing. Saving a message manually remains a separate source operation |
| Context and result | Skips very short exchanges, takes up to 24 messages, consults the index and pages and can apply new pages directly | Short decisions qualify. Bounded batches include only new text. Every change requires approval |
| Cost | A separate curator model | The installation service with limits and wiki usage reporting |
| Recovery | Persists due times and a reading mark, retains failed work | Per-message references distinguish simultaneous sends and interrupted dispatches |

Run `test/postgres-wiki-capture.test.ts` with the [PostgreSQL proof](postgres-proof.md) and SQLite disabled. After building, `test/postgres-wiki-capture-web.test.ts` exercises the built server, Chromium and the Android decoder. Set `WIKI_SHOTS` to a directory to keep the [reader’s notice](images/wiki-capture.png).

## An edit suggested from a source

An owner or administrator requests one proposal at a time. The user confirms the request in the source view. Saving a note, file, web page, message or document as a source makes no model call. The local review of links and page histories also runs without a model.

`wikiIngestAgain` sends up to 12,000 characters of the selected text and 4,000 characters of the team's writing instructions to the configured AI service. It sends no original bytes, page content or other sources. The model has no tools. The server chooses the page from the source title, proposes creating the page or appending Markdown to an existing one and adds a source reference. It rejects an empty, incomplete or oversized response. The proposal waits for a person to approve it.

The call starts under the same administration and wiki locks as an edit. The server releases the transaction while waiting. It checks the administrator's role, source, instructions and page hash again before saving the proposal. A change can therefore stop an edit even after the provider charges for the call. A source can have only one outstanding request in this server. Up to two requests can run across the installation. The server does not automatically retry them.

After a conflict, `wikiRedoChange` asks for a new suggestion from the same source against the current page. The server retires the old proposal only when the new one commits. A failed request leaves the old conflict intact.

## Who reads and writes it

- The wiki is shared with the whole team, including future members. A person can save a note, upload a file, copy a message from an open channel everyone can read or publish an eligible team document. Sources survive later access changes. Only an approved proposal changes a page on behalf of the curator.
- Every present person reads and writes every page: the owner, admins, members, and members who see only some agents and channels (`access.mode: 'picked'`). This matches SQLite, where such a member reads every page that a person wrote by hand.
- The server reads the caller again from the database in the same transaction, using the id that its sign-in found. A removed person gets "You may not do that." for every method from the commit of their removal on. The pages and versions they wrote stay, under their id.
- Each installation is its own database and its own wiki.

## Pages

- **Title**: in one Unicode form (NFC), with no invisible characters and single spaces. An empty title gets "The page needs a title.". The limit is 120 characters and 200 bytes. A longer title gets "Title too long: use up to 120 characters.".
- **Key**: the title with `\ / : * ? " < > |` and control characters made `-`, leading dots removed, in lower case. Two spellings of one title (`Marcos Lima`, ` marcos  LIMA `, NFD) are one page. `A/b` and `A-b` are also one page. Every lookup, link and version uses the key.
- **Kind**: the one sent (at most 60 characters). Otherwise, the `tipo`, `type` or `kind` of a frontmatter block at the top of the body. Otherwise, the page keeps the kind it had. A new page gets "Other".
- **Body**: line ends become `\n`, trailing blank lines go, and the body ends in one newline. The limit is 1,000,000 characters. A frontmatter block at the top of the body (`key: value` lines, and `- item` lines under one key) is removed from the text. Its kind is used as described above. Its other keys are kept in `meta`, up to 30 keys, and the page's own keys win. Dates in the block are ignored. A paragraph between two rules stays text.
- **Meta**: the kept keys, then the kind and the creation and update dates. The keys follow the installation's language: `tipo`, `criada` and `atualizada` in Portuguese, `type`, `created` and `updated` in English.
- **Links**: `[[Page]]`, `[[Page|shown]]`, `[[Page#section]]` and `[[Folder/Page.md]]` outside code. `![[picture.png]]` and `[[fontes/…]]` are not page links. `missing` lists links that have no page. `backlinks` lists pages that link here.
- **Limit**: 5,000 pages per installation. A new page past the limit gets `core.postgresWiki.tooManyPages`. Existing pages can still change.
- `file` is empty: pages are rows, not files.

## Saving, conflicts and renames

`expectedHash` is the `hash` of the copy that the change was made on. The hash covers the title, kind, kept keys and body. The editor sends it on changes, deletions and restores to protect against a stale copy.

- If the page changed since that copy, the save gets "This page changed since it was opened. Reload it and make the change again.". The page does not change.
- If the page was deleted since that copy, the save gets the same refusal.
- The editor sends an empty `expectedHash` when creating a page. It means "a copy of no page". If a page already has this title, the editor shows an error and keeps the original.
- Without `expectedHash`, the save writes over the page, as on SQLite. A save in another spelling of a page's title gets `There's already a page called "<title>".` and does not overwrite it.
- A page that starts over, by itself after the connection dropped or because someone asked, keeps in its tab what was being written and what was saved with no answer ([wiki-reload.ts](../src/renderer/src/wiki-reload.ts)). It comes back only to the account that wrote it, after the page reads what the server has: what was saved is over, and whoever can no longer read or save it gets nothing. It still goes with the `expectedHash` of the copy it was written on, and only when the person saves it. Signing out clears it.
- What is typed between **Save** and its answer isn't part of that save. On the page, the editor stays open with it, and the next save goes over the page as it was just saved, with its new `expectedHash` and title. Whoever left the screen meanwhile is told, with the way back to the text. In the phone apps, the field takes nothing until the answer comes.
- `rename` names the page to change. Its key, its history and later log lines move to the new title. A rename to a title that another page uses gets `There's already a page called "<title>".`.
- A save that changes nothing (same title, kind, kept keys and body) writes no version and tells no page.

## History and restoring

- Each create, edit and delete is a row in `wiki_versions`, with the person, the time, the title and kind at that moment, and the body before and after. A rename is an edit with `renamed_from`. All versions are kept.
- `wikiHistory` returns the last 100 versions under the page's key. The versions of a deleted page stay under its key. A new page with the same title shows them too, as on SQLite.
- `wikiRestore` takes a version's `after` text, or the `before` text for a deletion. If the page exists, the text goes back on it as an edit with the reason "restored an earlier version". If the page was deleted, it comes back under its last title and the kind of that version. If the text is the same as the page's, nothing changes. A version id that does not exist gets "That version no longer exists.". A version with no text gets "There is no text to restore in that version.".

## Search

`wikiSearch({ q })` splits `q` into words of two or more letters or digits, up to 12. Case and accents do not matter: `orcamento` finds `Orçamento`. Words are matched literally inside the title and body: `%` and `_` are not patterns. Pages that contain every word come first. If no page contains them all, pages with any of the words are returned. Pages with the words in their title rank first, then the most recently updated. Each hit has about 200 characters around the first word found, with each word marked `**so**`, as one line.

## Pages and concurrency

- After a change commits, every open page gets a `wiki` event and reads again. A refusal, or a call that changed nothing (the same text, deleting a page that does not exist), tells no page.
- Writes take turns under one advisory lock for the wiki, after the shared administration lock. Two creations of one title at the same moment make one page. Two saves on the same copy keep one and refuse the other. Saves without a copy each apply in turn, and each one is in the history. The primary key on `key` holds the same in the database.
- Reads use a read-only, repeatable-read transaction.

## The page

The wiki screen checks the methods in the opening before showing the sources, schema, review and approval controls. Members can see findings. Only owners and administrators run a review, dismiss a finding, generate suggestions and decide proposals.

## The phone apps

On Android and the iPhone, the wiki's menu opens the sources, the review and the model to everyone, because the server lets every present person read them. Looking after them is for the owner and the administrators:

- **Sources.** Only they swipe a source to have it read again. The apps ask the same on SQLite, where the server would take it from anyone.
- **Review.** Only they have **Review now** and, on each finding, **Ignore**. Everyone else reads the findings.
- **Wiki model.** For everyone else it is text to read and select, without **Save**, and the screen says that only admins change it.

Someone who stops being an administrator with one of these screens open loses the buttons at once, and a tap that was on its way asks nothing of the server. If they were writing the model and still have server access, they can copy their draft until they leave the screen. When server access ends, those screens clear the server content and the draft. While temporarily offline, the sources and the review keep what they last read. If one has never loaded, it says why and offers **Try again**. Both also reload when the connection returns, and only an answer from the server says that there are no sources. A page's history does the same: it keeps the versions it last read, and says why when it has none to show. A tapped source that doesn't open says why over the list.

A save of the model that gets no answer may have reached the server, so the apps read the model again. If it isn't the text they sent, or can't be read, the screen says that there is no way to tell, and **Save** stays available, even to put the earlier text back. Saving the same text again changes nothing on the server. A refusal says why instead.

The rule is in the core of each app: `WikiUpkeep.ts` in `mobile/android` and `WikiUpkeep.swift` in `mobile/ios`, each with its tests. The [proposed changes](postgres-wiki-changes.md#who-only-reads-them) have their own.

## Differences from SQLite

- Pages are rows in PostgreSQL, not Markdown files in a folder. Nothing outside the app changes them, and there is no `esquema.md`, `índice.md` or `registro.md`. The log comes from the history.
- A source suggestion requires an explicit request. An automatic suggestion requires the channel grant above. A proposal changes pages only when an owner or administrator approves it.
- History is kept per installation in the database. On SQLite, members see history only from the moment the installation gained its second person. On PostgreSQL there is no such moment: everyone sees every version.
- Search folds accents and matches inside words. SQLite uses FTS5 prefix matching and ranks with BM25.
- `meta` keeps the kept keys and the dates. SQLite keeps the whole frontmatter of the file as it was written.
- 5,000 pages per installation. SQLite has no limit.

## Locales

The English and Portuguese catalogs include the server refusals in `core.postgresWiki.*` and the consent and review text in `ui.wiki.*`.

## Tests

`test/postgres-wiki-rules.test.ts` runs in the normal suite with no database: titles and keys, links, frontmatter, the hash, folding and search words, snippets, and refusals at the door.

`test/postgres-wiki-ui.test.tsx` runs in the normal suite: the screen on PostgreSQL asks only for the methods it lists and hides the rest, and on SQLite it keeps them.

`test/postgres-wiki.test.ts` runs against real PostgreSQL servers in Docker, so it runs only with `POSTGRES_PROOF=1`:

```sh
POSTGRES_PROOF=1 npx vitest run test/postgres-wiki.test.ts
```

It covers access for each kind of person, links and search, conflicts, renames, deletion and restoring, frontmatter, removed people, writes at the same moment, events after the commit, isolation between installations and the page limit. `test/postgres-drizzle-schema.test.ts` compares the two tables with the migrated database once `src/core/postgres/schema.ts` exports them.
