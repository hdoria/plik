# Agents in a file, on PostgreSQL

Whoever [manages agents](postgres-agents.md) can take agents out of an installation in a file, with the skills they use, and bring them into another. When asked, the file also takes their routines and channels. It carries what an agent is and what it is told. It never carries what the agent may reach, or anything the team said to it.

## Exporting

On an agent's page, open **More actions** and choose **Export**. Other agents can go in the same file. The server writes the file, and the page shows it before the download.

| In the file | Never in the file |
| --- | --- |
| Name, handle, role, look, effort and instructions | Conversations, memories, documents and wiki pages |
| Active skills of these agents: name, description, text | AI provider, model and account |
| Which of these agents use each skill | Connections, folders and people |
| When asked, routines: name, request, times, agent, and the channel's name or that it answers in private | Who a routine is of, who follows it, a model of its own, its runs, its results and what it read |
| When asked, channels: name, label, topic, threads, who answers, and which of these agents are in it | Who is in a channel, whether it was closed, its messages and its summary |

The server writes each field by name. A field added to an agent, a skill, a channel or a routine later stays home until someone adds it to `src/core/postgres/agent-transfer-format.ts`. A skill that every agent uses goes as a skill of the exported ones, and a skill shared with an agent that stays doesn't mention it.

**Take along** has two boxes, both off to begin with: their routines, and the channels they are in.

- They bring only what the person sees in the app today: their own routines, the ones of a channel they read, and the channels they read. Of someone else's personal routine, or of a closed channel they aren't in, the page says nothing: no name, and no count.
- A routine that answers in a channel takes that channel along, even with the second box off. A channel that is archived stays.
- Only the agents that go are named. When the agent that leads a channel stays, the file says nothing about who answers there.
- A routine with no day or no time, as an old one may be, can't go. The page lists it by name.

People write the instructions, the skills, the routines and the topics, so they can hold a name, a price or a password. The page asks to read them again, and lists what looks like a password or key, an email, a phone or document number, an address, or the name of someone here. It shows a password or key masked, whole: whatever follows the sign of "Password:" or `DB_PASS=` on the line, or is on the line under it, and all that quotes hold after it, or, out of a table, the rest of the line when nobody closes them. The list helps and can miss things: nothing is taken out of the file.

- **A link** right after the label, as in "Password: https://…", "Password of the store: https://…" or "Password (store): https://…", is the password, and none of it shows. A link further along the line, or after other words, as in "To change the password in the app: https://…", is listed as an address.
- **Inside an address**, only the key is masked: a password before the `@`, `?token=`, `?sig=`, and all that comes after the start of a webhook of Slack, Discord, Teams, Google Chat, Zapier or Make, or of a Telegram bot.
- **Without a sign**, as in "password - …", a title, a table or "the password is …", and after "pass:" and "PIN:", it counts only when what follows looks like a password. After "is", that takes a digit, a sign or a capital inside it, or quotes: "the password is required" says nothing, and neither does a plain word there. What a password has to be, as in "password - at least 8 characters", and what kind of thing a token is, as in "the token is OAuth2", say nothing either, as long as the line says nothing else and what comes under it is a sentence that seems to tell no password.
- **More than one line**: under "password: |" or "password: >", as YAML writes a long value, all of the block is the password. "value:" under "name: DB_PASS" is read as "DB_PASS:".
- **Lists**: under the name of several, as "Passwords:" or "## Passwords", each item is a password, whatever it says it opens ("Wi-Fi: …"). An item that reads as a sentence isn't, unless it holds a digit: the phone in "If the door sticks, call …" doesn't show there. Under a title with no sign an item counts only when what it says looks like a code, and an email does: "Questions: ana@…" under "## Passwords" doesn't show either. Under the name of one, as "Password:" or "Credentials:", only the items at the start of the list that are a value and nothing else count, and a link isn't one.
- **Lines with no mark** right under "Passwords:" count while each is a name, its sign and a short value, as in "Gate: …". One whose name says that it is to reach someone, as "Support: …" or "Sales: …", ends them, and what it says is listed. It knows only the common names: under "Passwords:", an email after any other name is taken for a password.
- **What it can't tell apart**: in "password: ab ana@…", with no quotes, only the first word is masked, for "password: ask ana@…" looks the same, and there the address is what someone should see. Quotes solve it.
- **In a table**, a title or a label may name the password along with something else, as in "Wi-Fi password", "Password (current)" or "User/Password". Under it, or beside it, what looks like a code is masked, in the first row too. A label or a title that names two things, as "User/Password", also names the next cell, as in "| User/Password | ana | … |", unless one cell holds both or the next one has a label. When the next column has a title of its own, a phone, an email or a link there is what that title says. A table inside a quotation is read like any other, but there a few plain words beside a label in the first row are masked as well.
- **More than one on a line**: once a line holds a password, it shows only up to the first word that a password goes by. "pass: blue bird / PIN: 4821" shows as "pass: ••••", though "blue bird" alone may not look like one. There, "code:" counts as such a word too. In a table row that holds a password, every cell under or beside such a word is masked, whatever it looks like. The same goes for the words before the label of a line that comes right after "Password:".
- **The list holds up to 50.** When there is more, it says so. A password with its label comes first, and the many cells that a column titled "Token" or "Key" may bring come last.

Someone who sees only some agents can export only those. To them, another agent's id gets the same answer as one that doesn't exist.

In the phone apps, the share button on the agent's page does the same, with the same two choices of routines and channels: the app shows the file, with each routine and each channel that goes in it, and then opens the phone's own sharing. Its copy of the file goes away one minute after the sharing ends, so that the app that took it has time to read it. It goes at once when the person signs out, and when the app opens again if it was closed before that minute was over.

## Importing

In **New agent**, choose **Import from a file**. The page shows every agent, skill, channel and routine with its whole text, the names they will have here, and what in the file stays out. Nothing is saved until the person confirms.

In the phone apps, it is in the **+** of the team, with the same preview. If the answer to an import gets lost, or the server fails at it, the app says that the agents may have come in, and **Try again** asks for the same import. With a server from before that, the app shows a new preview before it lets anyone import again.

A phone app from before it showed routines and channels brings none, and neither does a page that was open since before an update. To them the server says that the file has routines and channels and that they stay out. The same file, imported again where they show, brings its agents again along with them.

The phone app says it when the server is from before they could go in a file, and exports the agents alone. It imports only what its preview showed: when the server is updated between the two, they stay out. When it can't put a routine's schedule in words, it says so and sends the person to the page.

- Every agent comes in [in test](postgres-agents.md#testing-before-the-team-sees-it): only people who manage agents see it until its release. It has no wiki, folder or connection, and answers through the installation's default AI. A folder or a skill open to every agent here stays closed to it until the release too, because nobody here wrote what it is told.
- Someone who sees only some agents gets the ones they import added to [their selection](postgres-member-access.md), as with a channel they create. They can talk to them, edit them and release them right away. Nobody else's selection changes. If they stop managing agents, the ones still in test disappear for them, and come back with the permission or at the release. An administrator sees every agent, but may have a selection from before, which applies again if they become a member. What they import is added to it too.
- A skill comes in for the imported agents alone, never for every agent. Only the owner and administrators [add skills](postgres-skills.md). For anyone else who manages agents, the skills stay out and the page says so.
- A name that an agent, a person, a skill or a channel already has here gets a number: "Faro 2", `@faro-2`, `#sales-2`. Nothing here is replaced.
- A channel comes in new, closed, and with only the person who imports in it. It never joins one that is here. [An agent in test](postgres-agents.md#testing-before-the-team-sees-it) can't be in a channel, so it comes in with none: the page, and a line in the channel, say which agents to put there after their release. A lead agent is chosen then too.
- A routine comes in off, and is of the person who imports. It answers in their private conversation with the agent, or in the channel that came with it. One that answers in a channel shows once its agent is there. Turning it on goes by [the rules of every routine](postgres-routines.md), and one whose date has passed needs another date first. None runs by itself before that.
- Whoever can't create channels here brings none, nor the routines that answer in them. Whoever can't call an agent in private, or in channels, doesn't bring the routines that answer there. A channel's own routine is for the owner and administrators. The page lists what stays by name, with the reason, and the server checks it all again when it saves.
- A closed channel that the person can't read may already have the name of one in the file. The preview doesn't say so, because it would tell that the channel exists. The new one gets its number when it comes in.
- An import is one transaction. If any part fails, nothing comes in. The server reads and checks the file again, whatever the preview said.
- Only what the preview showed comes in. A person's permissions can change between the preview and the confirmation. When a skill, a channel or a routine that the preview left out could come in by then, or one that it showed no longer can, nothing comes in. The page or the app says so and shows the file again, for another confirmation. The number that a name in use gets isn't part of this.
- A page that was open since before an update, or an app from before this, can't tell the server what it showed. It still brings a file that has only agents for that person. With a skill, a channel or a routine that could come in, the server brings nothing and says to reload the page or to update the app.
- An import asked for twice comes in once. The page and the apps name each import with an id of their own, and send the same one when they ask again. The second request waits for the first, answers with the agents that one brought and that are still here, and tells nobody again. The id belongs to the person who used it, and is refused with another file. The server keeps it for 7 days, with the ids of what came in and a digest of the file, and never the file. Choosing the file again on the page, or opening the import again, starts another import.

The file is text from anywhere, and nothing in it is trusted:

- It holds up to 40 agents, 100 skills, 100 channels, 200 routines and 1,000,000 characters. An export that would go over is refused too.
- A file cut short, from a newer version, with a part this version doesn't know, or with two equal handles, skill names or channel names is refused with the reason. So is a routine of an agent or a channel that isn't in the file.
- Each value passes the rules that apply to an agent, a skill, a channel or a routine made here. A skill's name becomes a short slug. No name is ever a path, an id or an address.
- Characters that don't show, such as direction marks and tags, are removed from the texts, so the preview shows what the agent will be told. More than two empty lines in a row become two, and 80 blanks in a row become one space, so that nothing hides after them. A line with only signs that draw nothing, such as a joiner, an empty Braille cell or a place Unicode gives to no character, counts as empty.

## The format

A JSON object with `format` `"popos-agents"`, `version` `1` or `2`, and these lists:

```json
{
  "agents": [
    {
      "effort": "low",
      "handle": "faro",
      "instructions": "Answer in two sentences.",
      "look": { "color": "teal" },
      "name": "Faro",
      "role": "Support"
    }
  ],
  "format": "popos-agents",
  "skills": [
    {
      "agents": ["faro"],
      "body": "1. Read the numbers.",
      "description": "When asked for the week.",
      "name": "weekly-report"
    }
  ],
  "version": 1
}
```

`look`, `role` and `effort` can be left out: an agent without a look gets a color. Each skill names one agent of the file at least. A change that an older version couldn't read takes a new `version`.

With a routine or a channel, `version` is `2` and there are two more lists. A file with neither is written as version `1`, which an installation from before them reads.

```json
{
  "channels": [
    {
      "agents": ["faro"],
      "answers": "lead",
      "label": "Sales",
      "lead": "faro",
      "name": "sales",
      "threads": true,
      "topic": "Orders and prices"
    }
  ],
  "routines": [
    {
      "agent": "faro",
      "channel": "sales",
      "name": "Morning report",
      "prompt": "Sum up yesterday's orders.",
      "schedule": { "days": [1, 2, 3, 4, 5], "time": "09:00" },
      "shared": true
    }
  ]
}
```

`answers` is `"mention"`, `"auto"` or `"lead"`, and can be left out. `lead` goes with `"lead"` alone, and is one of the channel's agents. A routine with no `channel` answers in private. `shared` says that it is the channel's own, and not one person's. A `schedule` can also have `times`, `date`, `once` and `monthDay`.

The team file that Tucano exports, Markdown with a `tucano-team` block, is accepted too. Its agents, skills, routines and channels come in by the same rules. Its connectors, models and structure stay out, and the page lists them. A routine that starts from a trigger stays too, because its address and its secret are of that installation, and so does one that breaks a rule here. The page lists each by name. In Tucano an agent posts in a channel it isn't in. Here it has to be in it, so the page names it among the agents to put there. Tucano writes a skill that every agent uses, and one whose agents stayed out of the file, the same way: with no agents. Here both come in for all the agents of the file, and for no other.

## From OpenClaw

An agent made in [OpenClaw](https://docs.openclaw.ai) comes in from the package of its Template. There, run `openclaw templates build` and keep the `.tgz` it makes. Here, choose that file in **Import from a file**, on the page or in a phone app. The preview says that it is a Template from OpenClaw, shows the agent and its skills whole, and lists by name what stays out, with what the agent goes without.

Only this format comes in: a `.tgz` with a `package.json` whose `openclaw.template` is `"CLAW.md"`, and a `CLAW.md` of `schemaVersion` `1`, as OpenClaw 2026.12.25 writes them. Another `schemaVersion` is refused, and so is a package of the format before it (`openclaw.claw`) or a `CLAW.md` sent alone, because its files are in the package. This installation never guesses what a package is.

| In the package | Here |
| --- | --- |
| The agent's `name`, or its `identity.name`, or its `id` | Name |
| `id` | Handle |
| `description` | Role, cut with "..." when it is longer than a role |
| `AGENTS.md`, `SOUL.md` (or the text under the head of `CLAW.md`), `IDENTITY.md` and `TOOLS.md` | Instructions, in this order. With more than one, each has its name as a title, since they mention each other by it |
| A skill with a folder in the package | A skill, with the name, the description and the text of its `SKILL.md` |

Everything else stays out, and the page says so in these groups:

| Group | What it has |
| --- | --- |
| Connections | `mcpServers`, by name alone: never a command, an address, a header or a variable |
| Plugins | `plugins` |
| What ran by itself | `automations`, `HEARTBEAT.md` and `heartbeat`. None becomes a routine, not even one that is off |
| Skills that the package only names | A skill with a `ref`, whose text is in ClawHub. The server never fetches it |
| Files and settings of these skills | A script, a picture or a requirement of a skill that came in |
| Files | The rest of the package, and what `workspace.files` copies |
| The first conversation | `BOOTSTRAP.md` |
| Settings | Model, tools, sandbox, memory, look and the like. The agent starts on the default AI, at low effort |
| Parts this version doesn't know | Any other field |

Each group shows up to 50 names and says how many more there are. A name that looks like a password, an address or a telephone shows only as its number in the package, as in "#2". The names are the package's own words, so they come in a box, apart from what the page says. Whatever the instructions or a skill say comes in as it is, and the preview shows all of it: read it for a password before you import.

The package is a file from anywhere too:

- It takes up to 1 MB as it comes, 8 MB unpacked, 4,096 files and 1 MB in each, and 65,536 characters of YAML in all of its heads together, which are slow to read. It is read in memory: nothing in it is written to disk, opened, run or fetched.
- One with a link, a device, a folder that has something in itself, a path that goes up or starts at the root or at a drive, or two names that some system takes for the same one is refused whole. So is one with a name in `CLAW.md` that leaves the package.
- One that is cut short, changed on the way or with something after its end is refused, and so is a `CLAW.md` with an alias, a tag, a merged key, the same key twice or a version of YAML of its own.
- A skill or a part of the instructions that `CLAW.md` names and the package doesn't have is refused with its name. So are instructions over what an agent takes: they are never cut.
- From there on, the agent and its skills follow [the same rules as in any file](#importing): in test, with no access, once for each request, and checked again at the import.

## On a new installation

Whoever makes an installation can [leave a file for its owner](new-client.md#with-a-team-ready), who sees all of it on [the first setup](first-setup.md#a-team-that-came-with-the-installation) and confirms. The first setup also takes a file in place of a job. Both come in by the rules above, and once.

## Not here yet

Choosing which agents of a file come in, and files of other apps.

From OpenClaw, its format before the Template, an agent's folder as it is on the computer, and the text of a skill that is only in ClawHub.

## Verification

```sh
npx vitest run test/agent-transfer-openclaw.test.ts
npx vitest run test/agent-transfer-format.test.ts test/agent-transfer-team-format.test.ts test/agent-transfer-ui.test.tsx
NODE_OPTIONS=--no-experimental-sqlite POSTGRES_PROOF=1 npx vitest run test/postgres-agent-transfer.test.ts
```
