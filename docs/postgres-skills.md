# Team skills on PostgreSQL

Open Knowledge and choose Skills. Owners and administrators can create, edit, archive, reactivate and delete recipes. Members can read active recipes assigned to at least one active agent they can see. A recipe for all agents is visible to every member. An agent [in test](postgres-agents.md#testing-before-the-team-sees-it) uses it only after its release. An archived agent keeps its assignments. An assignment list becomes global only when an administrator saves it empty. [An agent's page](postgres-agents.md#its-channels-skills-and-connectors) gives it a skill or takes one away, and never leaves the list empty.

## Creating and editing

The library accepts Markdown recipes with a name and a description of when to use them. A name is unique among active recipes. The server normalizes it to a short slug. To import recipes, choose multiple files or a folder in the browser. Review the names and descriptions locally, search and tick the recipes to send, then choose all agents or specific agents and confirm. Only the chosen files travel to the server, without their paths. An agent selection that has gone stale stops the import. The server never widens it to all agents.

### Batch decisions for #1316

- Up to 64 candidate files and 4 MiB in total, so a full base64 upload fits the regular RPC request limit. Each recipe must be a UTF-8 `SKILL.md` up to 256 KiB with name and description in the frontmatter and a nonempty body. A folder can also contain references, scripts and other files. The browser counts and skips entries with names other than `SKILL.md` before applying either limit. It reads no oversized file. Invalid recipes, individually selected files with other names and repeated normalized names get a reason each. The first valid file with an available name wins. The server checks names again under the library lock.
- [Tucano 564bf7ae](https://github.com/eduwxyz/tucano/commit/564bf7aea18f0db8b30fb4135ab00a4001586e48) links local paths. Its `test/skill-import-ui.test.tsx` covers ticking a search, keeping selections across searches and reporting failures. Its `test/skills.test.ts` checks shared assignments, a taken name and repeated paths. Here `importSkills` takes copies. Two files with the same name produce a visible duplicate, even if their contents match. A database failure rolls back all valid rows and their receipt together. The preview shows names, descriptions and validation errors. It omits Tucano’s estimates of token costs and warnings about long recipes and scripts. Only the Markdown is copied, without the accompanying scripts.
- A batch has one client id and a seven-day receipt scoped to the administrator. After a lost answer or generic failure the page checks the receipt before retrying. The check carries the same content to verify the request. Both uploads allow extra time for large batches, up to two minutes per call. Reloading or signing out clears pending identifiers on the device. A replay reports the original outcome by position, even after a rename, archive or deletion. It never reactivates a recipe. The browser and connected desktop share the page. The native phone apps have no file importer.

The server has no access to a client's local skill folders. It accepts neither linked paths nor archives. The library has no script runner. Agent proposals and terminal discovery are outside this workflow.

The page and the phone apps give each new recipe an id of their own (`clientId`). If the answer is lost and the person saves the same recipe again, the server knows the id. It answers with the recipe it made the first time, as it is now, even if someone renamed, edited or archived it since, and tells no one again. If someone deleted it, the server says so and doesn't make it again; only another save, after that answer, makes a new one. With other words it is a new recipe, with another id. The server keeps the id for seven days, for that person alone, and checks first that they are still an administrator. The older single-file RPC `importSkill` remains for older clients. It assigns all agents and refuses an active name.

Every change to an existing recipe requires the revision the editor saw in `expectedAt`. Editing or restoring saves the previous text in history. Restoring keeps current assignments. If a different active recipe has taken the historical name, the restored recipe keeps its current name. Only administrators and the owner can view older versions. Deletion also deletes those versions.

A recipe being written comes back in its form after the page starts over, [as a routine does](postgres-routines.md#when-the-page-starts-over). When someone changed the recipe meanwhile, the form says so and then saves over the revision that is there, whose text stays in the history. One that was archived or deleted meanwhile is refused on saving, with the words still in the form. What the save of a new one made is asked with `skillMade`, by the id it went with, so a recipe that another administrator made with the same words is never taken for it. Whoever is no longer an administrator doesn't get the form back.

## Agent access

An agent can request an assigned recipe while answering a person or running a [routine](postgres-routines.md#what-a-run-looks-up). A retry cannot use it. For a channel, the server checks all current readers, including offline members. A recipe limited to selected agents can be used in that channel only when all readers can see the responding agent.

- `list_skills` looks for names and descriptions. An empty query lists up to 16 active matches, with descriptions up to 240 characters.
- `read_skill` accepts an exact normalized name. The result carries the first 12,000 characters and whether the recipe continues. The service can receive the full text of a short recipe.
- Both calls use the same [three-read budget](postgres-agents.md#reading-the-wiki-and-documents) as documents and wiki pages. After a lookup the service can only read more, answer or ask for [a change in a connected service](postgres-connectors.md#approve-a-change). The server checks the current audience, assignment and revision of each returned recipe before another call and again before publishing.

An edit or withdrawal can stop an answer in progress. It cannot recall earlier provider calls or erase a published answer. After a [restore](postgres-restore.md#reviewing-skills) review the archived recipes before making them available again.

## Verification

With Node 24, Docker and Chromium, build the app and run the PostgreSQL checks.

```sh
NODE_OPTIONS=--no-experimental-sqlite npm run build
NODE_OPTIONS=--no-experimental-sqlite POSTGRES_PROOF=1 POSTGRES_WEB_OPENING=1 npx vitest run test/postgres-skill*.test.* test/postgres-agent-knowledge.test.ts test/postgres-restore.test.ts test/postgres-web-chat-ui.test.ts --maxWorkers=2
```
