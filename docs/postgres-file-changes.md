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

The native phone clients do not have Tucano's work panel or the conversation file picker. Their existing attachment options keep their scope. The ZIP draft #1400 also touches the agent file checks. This change does not enable ZIP, change ordinary upload consent or depend on pending migrations.

## Verifying delivery

On a [disposable installation](postgres-proof.md), run `test/postgres-web-computers-ui.test.ts` against the built server with Chromium, `POSTGRES_PROOF=1` and `NODE_OPTIONS=--no-experimental-sqlite`. The runner fixture attaches two fictional sales reports and a Python file. After disconnecting the computer, the test reopens the conversation and chooses the older report. It compares both image digests at the simulated provider, checks pixels on the numbered copy and checks each line reference against the source received. It counts the person's messages in PostgreSQL before and after each explicit send.

The [comparison](images/pt/change-compare.png), [image notes](images/pt/change-image.png) and [code notes](images/pt/change-code.png) show the shared renderer before sending. A connected computer can also get the original file. The panel names this destination and checks it again before sending.

`test/postgres-chosen-files.test.ts` covers the channel, a provider without vision, a missing service, a missing recipient, membership changes and the receipt. `test/file-change.test.ts` covers message construction, byte limits, lost replies, invalid text and version grouping. A renamed revision is linked when the agent replies with one picture to a message sharing the marked copy and one chosen original. Matching names alone cannot link across threads.
