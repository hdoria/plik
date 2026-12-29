# Asking for changes to an agent's file

Decision before implementation, issue #1312. Base 82784c5b64eb329ea05f047d85ee71b9d467f1fa. Reference [Tucano fb76bbb3](https://github.com/eduwxyz/tucano/commit/fb76bbb3220ddcaf8b563c89e9863db978fc8233).

Keep the [file consent and access rules](postgres-agents.md#files-sent-to-an-agent) and the message receipt. A point or line creates a local note. The person must choose to share the named file with its author for this message and then send. A channel request addresses that agent by handle. The server checks the allowed id, the source, its audience and the model again. A second agent mentioned in a note cannot receive the file. A failed drawing must leave the notes unsent.

| Tucano | PostgreSQL server and shared web/desktop renderer |
| --- | --- |
| Lightbox, PictureView and picture-marks draw numbered spots on a copy. A keyboard click marks the centre. | Use the clicked attachment, including an earlier version. Send the original by id and the numbered copy as an attachment. Both count towards the limit. The consent names both. |
| WorkPanel and Diff identify a Git patch line by path, number and excerpt. work-changes.test exercises local Git. | The server has no checkout of the runner's repository. Show lines of the actual source attachment returned by the agent. Send that exact file by id, and numbered line references. Keep code out of the person's instructions. The runner is asked to export source as UTF-8 text (for example `report.py.txt`), as [ADR 0016](adr/0016-computador-dos-agentes.md) excludes executable attachments. Existing text attachments also work. The editor checks the 80,000 character limit before offering a line. No new type of ordinary upload is shared. |
| NoteBox collects several notes. Enter can send them. | Keep the native keyboard controls. Require separate consent and a final Send action. Keep the draft bound to one attachment. |
| picture-versions and work-ui.test group by agent, conversation, source and marked requests. | PostgreSQL calls every attachment source anexo. Use the message author, the actual chosen file on the reply and matching filenames in the same thread. No overwrites and no new table. |
| The reference can send the words alone if drawing fails. | Do not fall back to text. Model checks use the effective service, including the installation default, without revealing its configuration. |

The native phone clients do not have Tucano's work panel or the conversation file picker. Their existing attachment options keep their scope. The ZIP draft #1400 also touches the agent file checks. This change does not enable ZIP, change ordinary upload consent or depend on pending migrations.
