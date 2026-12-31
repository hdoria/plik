# Asking for changes to an agent's file

Decision before implementation, issue #1312. Base 82784c5b64eb329ea05f047d85ee71b9d467f1fa. Reference [Tucano fb76bbb3](https://github.com/eduwxyz/tucano/commit/fb76bbb3220ddcaf8b563c89e9863db978fc8233).

Keep the [file consent and access rules](postgres-agents.md#files-sent-to-an-agent) and the message receipt. A point or line creates a local note. The person must choose to share the named file with its author for this message and then send. A channel request addresses that agent by handle. The server checks the allowed id, the source, its audience and the model again. A second agent mentioned in a note cannot receive the file. A failed drawing must leave the notes unsent.

| Tucano | PostgreSQL server and shared web/desktop renderer |
| --- | --- |
| Lightbox, PictureView and picture-marks draw numbered spots on a copy. A keyboard click marks the centre. | Use the clicked attachment, including an earlier version. Send the original by id and the numbered copy as an attachment. Both count towards the limit. The consent names both. |
| WorkPanel and Diff identify a Git patch line by path, number and excerpt. work-changes.test exercises local Git. | The server has no checkout of the runner's repository. Show lines of the actual source attachment returned by the agent. Send that exact file by id, and numbered line references. Keep code out of the person's instructions. The runner is asked to export source as UTF-8 text (for example `report.py.txt`), as [ADR 0016](adr/0016-computador-dos-agentes.md) excludes executable attachments. Existing text attachments also work. The editor checks the 80,000 character limit before offering a line. Once the document reader returns the same content, restore source spacing and blank lines on chosen agent text before applying the shared character budget. No new type of ordinary upload is shared. |
| NoteBox collects several notes. Enter can send them. | Keep the native keyboard controls. Require separate consent and a final Send action. Keep the draft bound to one attachment. |
| picture-versions and work-ui.test group by agent, conversation, source and marked requests. | PostgreSQL calls every attachment source anexo. Use the message author, the actual chosen file on the reply and matching filenames in the same thread. No overwrites and no new table. |
| The reference can send the words alone if drawing fails. | Do not fall back to text. Model checks use the effective service, including the installation default, without revealing its configuration. |

The native phone clients do not have Tucano's work panel or the conversation file picker. Their existing attachment options keep their scope. The ZIP support from #1400 has its own consent. A change request never opts into ZIP sharing or changes ordinary upload consent.

## Verifying delivery

On a [disposable installation](postgres-proof.md), run `test/postgres-web-computers-ui.test.ts` against the built server with Chromium, `POSTGRES_PROOF=1` and `NODE_OPTIONS=--no-experimental-sqlite`. The runner fixture attaches two fictional sales reports and a Python file. After revoking the agent’s access to the computer, the test reopens the conversation and chooses the older report. A second tab then grants and revokes access while the editor misses those notifications. The same notes must survive and the original must only go to the confirmed destination. It compares both image digests at the simulated provider, checks pixels on the numbered copy and checks each line reference against the source received. It counts the person's messages in PostgreSQL before and after each explicit send.

The [comparison](images/pt/change-compare.png), [image notes](images/pt/change-image.png) and [code notes](images/pt/change-code.png) show the shared renderer before sending. A connected computer can also get the original file. The panel names this destination and checks it again before sending.

`test/postgres-chosen-files.test.ts` covers the channel, a provider without vision, a missing service, a missing recipient, membership changes and the receipt. `test/file-change.test.ts` covers message construction, byte limits, lost replies, invalid text and version grouping. A renamed revision is linked when the agent replies with one picture to a message sharing the marked copy and one chosen original. Matching names alone cannot link across threads.

## Binding the destination through dispatch

Decision after review of 28614d8f6. A last read in the client alone cannot protect the interval between accepting the message and running the agent. Record the choice shown for this request in `agent_replies.chosen_computer` and the send receipt. Check it against the available destination inside the send transaction. A request accepted without a computer stays inline even if one becomes available later. A request that requires a computer stops if access goes away. An approved repeat with internet keeps the same destination. A null value identifies earlier callers of the ordinary file picker and preserves their existing behavior. A change request always sends the boolean.

Decision after main merged message versions in 031f1c1e4. Keep the published migrations through 0121 intact. Use 0122 for the chosen computer and 0123 for the marked picture. Only the filenames of these two pending migrations change. Discard proof databases created from earlier drafts before testing this revision.

A missing offer cannot rule out an earlier send. Preserve its request id until the receipt is readable or a send receives a definite refusal. Rechecking computer access keeps the editor mounted for the same person and attachment. The permission applies only to the notes and destination reviewed.

## Identity and access while the panel is open

Decision after review of 7d36f0bd9. Use stable person, conversation, thread, author and file identifiers plus the ordered positions and note text for an unconfirmed send. The author's handle, translated message and rendered PNG can change between attempts. Look up the earlier receipt before using a refreshed offer. The same identity keeps a draft when the author's profile changes. Refresh available versions on changes to the pictures in the conversation, retaining the original selection. Recheck required computer access both immediately before the outbound call and under the publication lock. Restore source whitespace using the same Unicode whitespace class that the reader trims.

## When a refresh receives no answer

Decision after review of 0121ef1de. A lost refresh cannot confirm that the person lost access. Keep the open draft for the same person and file, clear permission and block sending. After the bounded read retries, let the person explicitly retry the read without sending their notes. A successful read requires fresh consent. A refusal, missing file or loss of the current target still removes the editor.

## Removing a picture while comparing versions

Decision after review of 99ce5f324. A comparison or preview belongs to the visible set of picture versions. When that set changes, return to the selected original with its draft and require consent again. If the selected file itself is removed, close the editor as before.

Decision after review of 152b9e10e. The server finds versions across the full conversation. A message deletion or file removal in that conversation must invalidate the open preview even when the affected message is outside the loaded history. Use the history change events, which also cover unloaded messages. Keep other conversations and ordinary text edits out of this refresh.

## Recognizing a marked request and keeping the field visible

Decision after review of 9072cc7dc. A person may share one earlier image and a PDF or a different picture without asking for a revision. Treat a renamed answer as a revision only when a single uploaded image explicitly marks the one chosen original. Keep the existing checks on sharing, recipients and file access. Record that fact as a boolean on the queued reply (migration 0119) and include it in the receipt and an approved network retry. The chosen file already identifies the original. Earlier replies default to false. Matching filenames still work independently.

Keep the consent controls in the document flow while writing a note so they cannot cover the focused field. This applies to both code and pictures.

## Pausing the agents

Decision after review of 1298b8ea4. A pause affects delivery. It does not revoke access to the file. Preserve notes in the open editor, explain the pause, block sending and require fresh consent after a new availability check. A missing file or lost access still removes the editor.

The change panel supplies an explicit computer choice for both image and code requests. Use it to distinguish these requests from ordinary chat. Refuse the transaction if the agent is paused or its service is unavailable at write time. A previous receipt still confirms an already accepted send. A pause after a committed request follows the ordinary cancellation rules.

Decision after review of 2e53e8b6f. A send can be in transit through a pause and a resume. Bind the editor's permission to the pause revision returned with the offer. Compare that revision on the final read and in the send transaction under the shared administration lock. Missing or stale permission cannot create a message. Check for an existing receipt first, since the pause revision limits when a send may commit and does not change its contents.

## Lost confirmations and missed pause events

Decision after review of c543851d3. The editor requires an unchanged offer to start a write. A receipt read after a lost answer only requires the same open draft and access. The marked copy itself can change the pictures in that conversation before confirmation arrives. Never repeat the write to find out. If the browser missed both pause events and the write is refused for a stale revision, identify that refusal by code, refresh the offer and require one new consent. Ignore late results after the person or draft changes.

## A missed change of destination

Decision after review of d983240b9. A tab can miss a computer grant or revocation. After checking for an existing receipt, refresh a stale offer when the last read disagrees with the editor or when the server refuses the chosen files at write time. Keep the notes if access still holds, display the new destination and require fresh consent. The refresh cannot send anything.

## Losing just the resume event

Decision after review of 3d353b955. A fresh offer reports whether the installation is paused separately from whether the model accepts a file. A read for the current draft may reconcile a missed pause or resume only if no newer pause notification or session change intervened. This changes the local display and never calls the administrative pause operation. While blocked, let the person check again without writing, losing notes or restoring earlier permission.

## A pause during the last read or the write

Decision after review of c127c0a8a. A tab may miss the pause while a request is in flight. Identify a refusal during an active pause by code for file changes. Recheck availability without writing and tie the pause explanation to the paused state. A refreshed editor must keep the notes and let the person confirm once after the agents resume. Use shared translations for destination and revision changes reported by either the page or the server.

## An offer replaced during a request

Decision after review of 4bc521596. Only the exact offer the person approved can start a write. Once a write has been refused, the same open draft can recheck availability even if a different offer arrived in the meantime. A check cannot authorize or repeat a send. A warning about preparing a file belongs to the offer that started that check. A refusal during a pause can explain who may resume the agents while they remain paused.

## A missing receipt and a refusal about the notes

Decision after review of 690f133af. Keep the outcome of an attempted send separate from the offer that describes the file. A refusal about the submitted notes belongs to the open draft. It remains visible across availability changes. Only local preparation warnings expire with the initiating offer. After an unconfirmed attempt, retain the request ID and check availability again for the same open draft, including when the receipt read reports a pause or cannot finish. None of these reads can repeat a write or grant consent.

## A receipt can confirm a send during a pause

Decision after review of c9af1e633. Confirmation settles the previous request. Availability governs the next one. Recheck the file in the same open editor after each attempt, including a confirmed receipt on the initial read or after a lost answer. The extra read uses the existing session and pause ordering guards. It cannot repeat the write, restore consent or change the outcome of the previous request.

## Comparing versions after the original disappears

Decision after review of 51dde9d8f. Give a marked original priority while it is visible. If it was removed or falls outside the reader’s history, compare remaining pictures by name within the same thread. A missing ID cannot link different names or threads. The query still considers only readable pictures from the same agent and conversation.

## An audience change while the file is open

Decision after review of 0d3678bd3. A person joining a closed channel may be unable to read an earlier attachment. Recheck the button and open editor on changes to that audience, including a new join time, and when the server updates people or the history boundary. Ordinary read markers and new messages do not change the audience. Only a fresh answer can offer the file again. A refusal clears the editor. No new answer grants consent or sends a message.
