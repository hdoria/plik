# The search's page of results

**Go to** (Ctrl+K, or ⌘K on a Mac) is for a quick hop: it shows a few results while someone types. Its last line, **All results for "…"**, opens a page with everything that has the same words, a page at a time, with filters. Opened from a search inside a conversation, the page starts filtered by that conversation.

The page is there on a server on PostgreSQL that announces `searchResults`. **Go to** and the phone apps keep `searchMessages`, `wikiSearch` and `docSearch`, with the answers they had.

## What each filter does

One kind of thing is searched at a time: messages, the wiki or documents.

| Filter | Messages | Wiki | Documents |
| --- | --- | --- | --- |
| Words | The text has them together, as they were written | The page has every word, or some of them when no page has all | The name or the text has every word |
| From, until | When it was sent | When it last changed | When it last changed |
| Written by | A person or an agent | Doesn't apply | Doesn't apply |
| Conversation | A channel or a direct conversation | Doesn't apply | Doesn't apply |

Accents and capitals don't matter. Both days of a period are included. They start and end by the clock of the device, and the page says which time zone that is. The server gets two moments, never a day.

Messages come newest first. Wiki pages come with the words in their title first, then the last changed. Documents come the last changed first. Ties are settled by the id, so the order is always the same.

## Who sees what

Each page of results is a new request. The server reads the person's access again, in the same transaction as the search.

- A conversation that the person doesn't read, and what came before their history limit, are left out before any text is looked at. So neither the results, nor whether there are more, nor how far back the search got tells that something else is there.
- Filtering by a conversation that the person doesn't read gives the same answer as one that doesn't exist. So does filtering by an agent that they don't see: a message of its may be in a channel they read, without the agent's name, and the filter doesn't say whose it is.
- There is no total. The page says how many results are on it, and whether there may be more.
- The names to choose from are the ones the page already has. Nothing is asked of the server to fill them.
- When someone loses a conversation, its results leave the page with that event, and a result opens only after being checked again. When something changes in the wiki or in Documents, the list is read again.

## Pages

`next` is a cursor. It has the time and the id of the last message, page or document that was listed, and a digest of the kind, the words and the filters. It has no access in it: someone who writes one by hand only starts somewhere else in what they already see. With other words or filters, the server refuses it.

Messages are numbered across the whole installation, closed channels too, so a cursor never has that number.

## When a search stops early

A page of messages goes through at most 20,000 messages that the person reads, and compares at most 576 texts or 8 MB of them. When it gets there before the page is full, the answer has `searchedTo`, the moment it got back to, and `next`. The page says so, and **Look further back** goes on from there. It never says that nothing was found because it stopped.

No statement of a search runs for more than ten seconds. One that does fails, and the page says that the search didn't finish.

## Leaving and coming back

The words and the filters are in the page's address, so a reload keeps them. The results, the place in the list and the result that was opened stay in memory. **Back to the results**, over what was opened, leads to the same place, and so do the app's own ways back: Alt+←, Ctrl+[ (⌘[ on a Mac) and the mouse's side button. Signing out clears all of it, the address too.

## With the keyboard

The field has the focus when the page opens. ↓ goes to the first result, ↑ and ↓ go along the list, Home and End go to its ends, and ↑ on the first one goes back to the field. Tab goes through the filters and the results in the order they are on the screen.

## Checking

With the [proof's environment](postgres-proof.md):

```sh
NODE_OPTIONS=--no-experimental-sqlite POSTGRES_PROOF=1 npx vitest run --maxWorkers=1 \
  test/postgres-search-results.test.ts
npx vitest run test/search-page-ui.test.tsx test/web-address.test.ts
```

After `npm run build`, and with Chromium, `test/postgres-web-search-results-ui.test.ts` does it all in a browser.
