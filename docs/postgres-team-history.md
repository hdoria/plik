# Team history on PostgreSQL

In People and roles, the owner and administrators can review changes to the installation and see who left in the last 30 days. The owner can also [purge private data](postgres-person-exit.md) after a removal.

The server identifies the reader from the session. For each request, including each new page, it checks the reader’s active base role in the same read-only `REPEATABLE READ` transaction as the results. A member who holds `manage_members` through a [custom role](postgres-administration.md#permissions) cannot open either view. Once a removal or demotion commits, the next request sees that change.

## Activity

`activity` returns up to 50 entries, newest first. It accepts two optional filters.

- `personId` selects the person who performed the action. To find actions by a former member, use that person’s ID.
- `kind` matches one action such as `person.removed` or a family such as `person`, `invite`, `role`, `members`, `agent`, `document`, `routine`, `connector`, `destination`, `web`, `browser` or `team`. An unknown kind returns an empty page. The filter on the page doesn’t offer `browser` yet: no screen sets up [the browsers agents use](postgres-browser.md), so it would find nothing.

For the next page, keep the filters and send the last entry’s `at` as `before` and its `id` as `beforeId`. The server orders both fields descending. This lets a page end midway through a millisecond without losing the remaining entries. Sending only `before` requests entries strictly earlier than that millisecond.

Only actions in [ACTIVITY_KINDS](../src/shared/administration.ts) appear. Each entry contains the event ID, time in milliseconds, kind and actor ID when available. Actions on people can include the affected person’s ID, as [suspending and reactivating an account](postgres-suspension.md) do. The page takes names from the current people, the suspended accounts and recent departures. Joins, invites and base role changes can include the base roles involved. A join says whether it was by the [link for several people](postgres-administration.md#a-link-for-several-people). The end of that link says why it stopped: someone turned it off, made another, left, or took away someone's access or its maker's role. Entries about [team documents](postgres-documents.md#the-teams-log) can include the path of a team folder and, for a permanent deletion, the file's name. `files.removed` and `person.files_removed` say who [freed room for files](server.md#see-the-room-and-free-it), whose files they were, or that they were the team's, how many and how much, never their names or where they were. Entries about [routines](postgres-routines.md#the-teams-log) say only whether the routine is personal or a channel's. Entries about [connectors](postgres-connectors.md) name the connector and, for a change of access, the agent and what it may do. A reading or a decided request in a service also names the tool and the outcome, never what was sent or answered. A reading starts as one with no valid answer, and says so if the server stops before its end. One made before the history kept the outcome has none, and reads as one that worked. One made by [a service's card](postgres-connectors.md#a-form-or-a-diagram-in-the-answer), or a request that came from it, says so. `connector.screens` says who let a service's cards open, or stopped them, and where the service is. A reading in a [routine's run](postgres-routines.md#connected-services) says that a routine made it, never which one, under the person it ran for. So does a decided request that [a routine asked for](postgres-routines.md#a-change-it-asks-for), under whoever decided. Entries about the [allowed destinations](postgres-destinations.md) say which domains were put in or taken out, and where the server stopped an agent, a routine's run or a person from going, never the rest of the address. Entries about [agents' browsers](postgres-browser.md) name the browser and its agent, never the sites. `agent.paused` and `agent.resumed` say who [paused every agent](postgres-agents.md#pausing-every-agent) or let them work again. `agent.proposal` says who approved [a to-do an agent proposed](postgres-agents.md#a-to-do-for-the-persons-board), [a page of the wiki](postgres-agents.md#a-page-of-the-wiki) or [a memory](postgres-agent-memories.md) and which agent, without its title, notes or words. For a to-do and a decided request in a service, it also says when the person [changed the text first](postgres-agents.md#change-the-words-before-approving), without the text. The request in a service also says when the agent [may have run code, or read a file, a document, a web page or a service, before it](postgres-connectors.md#approve-a-change), never which one. `agent.updated` with `memory` says that someone changed or deleted what an agent keeps of a channel. Entries about [teams of people](postgres-teams.md) say what kind of change was made, without the team's name or the people it moved. The response omits invite codes and hashes, permission lists, custom role IDs, free text and conversation contents.

Each page uses its own snapshot. Reload the list to pick up entries that committed while you were paging through it.

## Recent departures

`removedPeople` lists people whose removal time falls between the server’s current time minus 30 days and the current time, inclusive. The most recent departure appears first. Each entry contains the person’s ID, name, base role and removal time. The required `about` field is empty. Pictures, access settings and preferences stay on the server.

The owner’s page sends `includeUnpurged: true` to include older departures until the owner deletes their private data. Only the owner may request that view. The optional `purgedAt` records when a purge completed.

The 30 days apply only to the default list. Older administrative activity can still appear with a generic label when a name is unavailable. This view offers no account recovery or data retention guarantee.

## When the team changes

Any change of the people may be the loss of the reader’s own access. Both cards empty at once, with nothing of them hidden in the page, and the page asks the server who reads. Once it answers that the reader still has access, they come back with the filters, up to ten pages of the entries that were there, and the keyboard where it was. All of that goes when the server refuses, and for another reader or role.

Until they are back, their place stays empty and as tall as it was, so the page doesn’t scroll. What comes back is how far down the page was, not the entry that was being read: with news on top, another one may be there. Whoever was past the tenth page of entries is left at the end of the ten. When an answer is lost, the page asks who reads again by itself, 1, 3 and 9 seconds after the first, second and third failure, and the place waits for it. The fourth failure lets it go, 13 seconds after the first when each one fails at once. A refusal lets it go right away.

Rows rise into place as they come. After a change of the people, those that come back don’t, nor what the change itself put on top of them: the people may change again right then, and a browser can’t hold the page where it was by rows that move.

An invite, an agent or a deletion that changes the activity puts what is new on top. It has a request of its own, at most one at a time and one second after the last, so a page of older entries on its way still arrives. When ten pages of news don’t reach the entries that were there, those are among the older ones again.

Once a deletion is made, a screen reader hears whose data it was, by the name on the list, and the keyboard stays on that person’s row.

## When a request fails

Without an answer, the page asks for a list again by itself, three times. After that the card says so and offers **Try again**. It keeps the filters and what it had, except the entries of another filter, and the other card is left alone. A deletion without an answer may have been made. The page never repeats it, and only offers it again for that person once the list says that it was not.

A refusal, or any other error the server answers with, can mean that the reader lost access. Both cards then leave the page, with everything in them.

## Verification

Run `npm test -- test/postgres-team-history.test.ts test/postgres-team-history-ui.test.tsx test/team-history-keeps-its-place-ui.test.tsx test/team-history-keeps-what-was-chosen-ui.test.tsx test/team-history-scroll-browser.test.ts` for the RPC and screen checks. The last one needs Chromium or Chrome. With Docker available, run `POSTGRES_PROOF=1 npm test -- test/postgres-team-history.test.ts` for the [PostgreSQL proof](postgres-proof.md), including tied timestamps, permission changes, the 30-day cutoff and isolation between installations.
