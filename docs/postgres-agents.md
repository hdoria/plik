# Agent conversations on PostgreSQL

This module stores agents, private conversations and pending replies for one installation. The web server on PostgreSQL serves them to the browser (see [In the browser](#in-the-browser)). The desktop connects to the same server.

## Who can call an agent

- Creating and editing an agent and reading its instructions require `manage_agents`. The administration log records ids and the names of changed fields.
- Sending a message requires `post`. Invoking an agent also requires `talk_to_agents`, and a private conversation requires `dm_agents`. A private conversation belongs to the person who opened it.
- In a team channel, mention an agent by handle. A message without a mention goes to no agent, unless the channel has a [lead agent or lets the AI choose one](#when-no-one-is-mentioned). Mentions inside code and replies written by agents do not start calls. A message naming more than three agents is rejected.
- `@everyone` and `@all` [notify people in the channel](postgres-notices.md). Only agents separately named in that message can answer. Both handles are reserved. An older agent with either handle remains available in its direct conversation. Change its handle to call it by name in a channel.
- When the installation has just one person and the channel has one active fixed agent, a message without a mention calls that agent, until someone chooses who answers there. Both conditions must still hold at dispatch and publication.

### When no one is mentioned

Whoever may edit a channel chooses, in its settings, who answers a message that mentions no one.

- **Only who is mentioned.** No agent answers by itself, even for someone alone in the installation. A team's channel starts this way.
- **A lead agent.** One of the agents [fixed in the channel](postgres-channels.md#who-answers-when-no-one-is-mentioned) reads each of those messages and answers the ones it can help with.
- **Automatic choice.** The AI reads each of those messages and says which of the channel's agents answers it, or that none does.

The lead is called as if whoever wrote had mentioned it, so the choice gives it nothing new. It answers with that person's access, only if they see the agent and hold `talk_to_agents`. It counts toward the [month's limit](postgres-reports.md#monthly-limit). Each message it reads is a request to the AI service, even when it ends up saying nothing, and the settings say so.

The lead stays out of:

- A message with an `@` outside code, whoever it names, and one with no letters or numbers.
- A thread it hasn't answered in.
- What agents, routines and to-dos write. An answer never calls another agent.
- The files of a message. They go only to the agents it calls with an `@`.
- An archived channel. An agent set aside, paused or [in test](#testing-before-the-team-sees-it) leads nothing meanwhile.

Because no one asked for it by name, it never gets in the way:

- The server tells it to answer only what is meant for it. When it has nothing to add, nothing goes to the channel, and whoever wrote sees the wait end.
- When it can't be called, the message goes out as usual. That covers a text too long for an agent, three replies already waiting, a missing permission and paused agents.
- Its replies take none of the three places that person has for the agents they call, and wait behind those.
- Leads read one message at a time in the whole installation, however many replies it can write at once. One waiting for its turn at a subscription holds that place too. What someone asks for finds the other places free, and waits for one reading at most when they share a subscription.
- When an edit makes the message too long for it, or puts an `@` in it, the lead stops, even once it began.
- The board shows nothing of it until it answers. What it read in silence is counted in [Behind the scenes](postgres-reports.md#behind-the-scenes), without a name.
- When its answer fails, no notice goes to the channel. Only whoever wrote sees the reason, with **Try again**. That attempt always answers.
- When trying again wouldn't help, whoever wrote sees nothing. That covers a subscription that serves only some people or is signed out, a limit that was reached, and an AI provider that isn't connected (`LASTING_FAILURES` in `src/shared/agents.ts`). Instead, whoever may choose the lead sees the reason over the field when they open the channel, on the page and in the phone apps. The apps send them to the browser to change who answers. It goes once the lead answers there again or, for a subscription that serves only some people, once the last person it left out is served or no longer reads the channel. The limit of whoever wrote is the other way around: only they see it.
- What ends without a word, or is stopped (by an edit, a removal, a pause or the person), leaves their last request as it was, with its **Try again** or **Continue**.

The answer says why that agent spoke, next to the time and to everyone who reads it: "answered as the channel's lead". It comes from `messages.picked`, saved with the answer, so it stays right after the choice changes.

The choice is checked again before the request leaves and before the answer is published. Changing the lead, or choosing another way, stops the ones still waiting. Taking the lead out of the channel, or deleting the agent, sets the channel to mentions only. An edit of a message calls no one.

#### When the AI chooses

Everything above holds for the agent it chooses too. What differs is how it gets there:

- The AI chooses among the agents fixed in the channel that whoever wrote sees, not set aside, released and, in a thread, that already answered in it. With one, it is called at once, with no question. With none, nobody is.
- The question goes to the installation's default AI, whatever AI those agents use, and the settings say so. When it can't be asked and trying again wouldn't help, whoever may change the channel's choice sees why, over the field, as for a lead. The same goes for an agent it chose that can't answer. The question carries what an agent would read there, shortened, and each agent's name, handle, role and first line of instructions. It has no tools.
- The question and the answer are one reading, in the same place as a lead's: only one goes at a time in the whole installation, and none takes the place of what someone asked for.
- The reply waits in the same queue from the start, so stopping it, pausing agents, an edit and a restart work as for any other. Until the AI answers it holds one of the agents it is choosing among. When that one, or the one the AI names, is archived or leaves the channel meanwhile, the choice goes on among those left. With one left, it is called with no question. With none, whoever wrote reads that nobody could be chosen.
- When the agent chosen is archived, leaves the channel or stops being seen by whoever wrote before any of its answer is out, the choice ends unfinished, even when the call then fails for another reason (`src/core/postgres/unfinished-choice.ts`). Archiving it, or taking it out of the channel, ends it at once and aborts the call. When whoever wrote only stops seeing it, it ends once the call does. Whoever wrote reads that nobody could be chosen, and nobody else hears of it. The AI doesn't choose again by itself: the request to that agent may be under way and billed already, and choosing would be billed too. A continuation of an answer already in the channel just ends.
- Each question counts toward the month's limit and appears on its own line in [Behind the scenes](postgres-reports.md#behind-the-scenes).
- When what comes back is not an agent on the list, nobody answers and whoever wrote can try again or mention one. Asked again, the AI chooses again, without the note they wrote for the agent.
- **Try again** is there while the channel has an agent to choose that whoever wrote sees, whatever became of the one the reply held. With none, the line over the field only says to mention one with @. It never says that the channel has agents they don't see.

The answer says "chosen by AI" and, in up to 120 characters, the reason the AI gave (`messages.picked_why`). That reason comes from what the AI read about each agent on the list. It is kept only when everyone who reads the channel at that moment sees all of them, and never when it names another one. Whoever gets the channel later reads it as it was kept. It goes when whoever wrote the question [deletes it](postgres-message-edits.md#o-que-muda). Without a reason, with a single agent and no question, or when an answer is asked for again, it says "answered by automatic choice". The code is in `src/core/postgres/agent-choice.ts`, and migration `0090_channel_choice.sql` adds what it saves.

#### Where it is

The code is in `src/core/postgres/channel-routing.ts`. Migration `0079_channel_answers.sql` adds the columns and leaves every channel as it was: until someone chooses, the rules above for one person and one fixed agent still hold.

## Role, look and instructions

Whoever holds `manage_agents` sets these three.

- The **role** says in up to 80 characters what the agent is here. Everyone who sees the agent reads it, and the model gets it before the instructions.
- The **look** is one of eight colors or a color of its own, and may add a drawn character with a finish. Everyone who sees the agent sees it. Without a look, the color comes from the agent's ID. The server refuses a character that `open-bot-avatar` can't draw and any field that is not part of a look.
- The **instructions** hold up to 50,000 characters and 100,000 bytes.

Deleting an agent removes its role and instructions. The name and look stay on the messages it wrote. The rules are in `src/core/postgres/agent-identity.ts`, and migration `0061_agent_identity.sql` adds the columns.

## Making an agent

The first agent of a new installation comes from [the first setup](first-setup.md).

**New agent** asks for the agent in two steps, and saves nothing before **Create agent**. The code is in `NewAgent.tsx` and `NewAgentJob.tsx`, under `src/renderer/src/components/`.

1. **Who it is.** The name, a color and a face. A new agent starts with one of the eight colors. The handle comes from the name until someone types another one under **Change**. The person can't continue with a malformed handle, or with one that belongs to an agent they can see. The server checks again, against people's names too, and its refusal brings the person back to this step.
2. **What it does.** The instructions and the role, from a description, from a template or blank. Trying another one keeps what was typed over the first. **More options** holds the wiki, the model and the effort. It opens by itself when the model needs attention, such as an account that wouldn't answer for everyone.

The templates are in `src/shared/agent-templates.ts`. They fill in text and grant nothing.

An agent can also come from [a file](agent-transfer.md) made in another installation, or from [the package of an OpenClaw Template](agent-transfer.md#from-openclaw). The first step has **Import from a file**, and an agent's page has **Export**.

### A draft from a description

With an AI service, the second step opens on **Describe with AI**. The person writes the job in a sentence. `draftAgent` returns instructions, a role and up to four accesses the job seems to need, among documents, the wiki and connectors. The person edits the text and creates the agent, or asks for another draft, which replaces the text.

- It requires `manage_agents`, checked again just before the text goes.
- Each person has one draft being written at a time, the last one they asked for. Asking for another, also on another tab or device, stops the one before it. The screen that still waits for that one says that another took its place. A request that is refused, for its length or because the person may no longer manage agents, stops nothing.
- Closing the window doesn't stop a draft: it ends by itself, or when the person asks for another.
- Only the description leaves the server, up to 2,000 characters. The AI service gets no names, documents or messages from the installation. The model picked under **More options** writes the draft, or the installation's default.
- The accesses are a list to read. The server keeps none of it and grants nothing.
- An answer that was cut, or that isn't the object the server asked for, is refused, and the person keeps their description.
- Each draft counts toward the [month's limit](postgres-reports.md#monthly-limit) and leaves a row in `ai_usage` with the purpose `agent-draft`. One that was stopped counts as [any call that was stopped](postgres-reports.md#monthly-limit): nothing if its text hadn't gone to the AI service, and otherwise all the room it took. Migration `0074_agent_draft_usage.sql` allows that purpose.

The code is in `src/core/postgres/agent-drafts.ts`.

The agent's conversation opens next. If the person may not write to agents, the agent's page opens instead. Someone whose access covers only some agents may not see the new one, and a notice says so. While that conversation is empty, whoever manages agents sees a shortcut to the agent's page. The owner and administrators also see the documents and the connectors (`AgentFirstSteps.tsx`). If the agent's role is still a template's and an AI is connected, whoever manages agents also sees three questions to start with, and one click sends one (`StarterQuestions.tsx`).

### Asking for an agent again after a lost answer

`createAgent` takes a `clientId`, the id that the page or the app gives each request, with up to 100 visible characters. The same request sent again with the same id makes no other agent, also when both arrive together. The receipt stays in `made_receipts` for 7 days ([made-once.ts](../src/core/postgres/made-once.ts)), with a digest of what was sent and not its words. It is written with the agent, so a request that failed leaves none.

- The server checks first that the person still manages agents, then the receipt, and only then the name, the handle and the limits, which are the ones of the agent it made.
- Whoever sees the agent gets it as it is now, archived or not. An archived agent still holds its name, so another couldn't be made in its place.
- Whoever doesn't see it gets only what they asked for, with the id and the date from the first answer. What was changed since stays out of it, and the page and the apps say the same as after the first answer: it was made, and they can't see it yet.
- The same id with other content is refused.
- An agent deleted meanwhile doesn't come back. The refusal has the code `not-found`, and what the page or the app sends next is another request.
- No one is told of the agent again.
- With `first: true` the id isn't used: the server finds [the first agent](first-setup.md) by itself.
- Without a `clientId`, the name is what stops a second agent, as before. The SQLite core doesn't use the field.

The page and the apps send the same id while the form asks for the same agent and the first request wasn't confirmed. The form stays filled until then. With the form changed, it is another request, and the server says that the name is in use. To someone who sees only some agents, the page and the apps say that the name may be of the agent they just made. The form put back as it was finds it. The page forgets the id when it is reloaded, the app when it closes, and both when the person signs out.

The apps look for the agent among the ones the person sees before they ask again. When it is there, they go on with it: they send only what changed in the form since, release it if the person unchecked the test, and put it in its channels.

### Testing before the team sees it

When there is more than one person, and whoever makes the agent sees every agent, the second step also offers **Test it before releasing it to the team**, already checked. An agent made that way stays in test until someone chooses **Release to the team**, in its conversation or on its page. The iPhone and Android apps offer the same choice and the same release.

While it is in test:

- Only people with `manage_agents` see the agent. To anyone else the server answers as if it didn't exist. A member whose access covers only some agents doesn't see it either, even with `manage_agents`, unless they [imported it](agent-transfer.md#importing).
- It answers in private conversations, and those spend from the [month's limit](postgres-reports.md#monthly-limit) like any other. A mention in a channel doesn't call it.
- It can't be fixed in a channel, given to a team or picked for a person. Its folders, connectors, skills and model can already be set, so the test runs with what it was given.
- It doesn't read a folder or a skill that is open to every agent, since [it may have come from a file](agent-transfer.md#importing) nobody here wrote. Those reach it at the release. To test with such a folder, give the agent access to it by name. The folder's access and the line over its conversation say so. A skill is either open to every agent or given to some, so one that is open waits for the release. **Selected agents** starts from the released ones.
- Someone who loses `manage_agents` stops seeing it, also on a page that is still opening, and an answer still being written for them isn't published. Their conversation with it comes back with the permission, or after the release.

Releasing it gives it to everyone who sees every agent, and gives it the folders and skills open to every agent. A person who sees only some agents, or a team, gets it when someone adds it. Whoever imported it has it already. There is no way back to test. To take an agent away from the team, [archive it](#archiving-and-restoring-an-agent). The release is in the administration log as `agent.released`.

`createAgent` without `testing` makes an agent the team sees at once. Migration `0075_agent_testing.sql` adds the column, and every agent from before it is released. The same migration makes [`effective_access`](postgres-member-access.md) name the agents in test someone doesn't see, so every reader of a person's access follows the rule. Since `0092_imported_agents.sql` it also leaves out the ones in the selection of someone who no longer manages agents.

## An agent's page

Whoever holds `manage_agents` changes an agent on its page, at `#/agent/<id>`. The gear in the sidebar, the agent's menu, the top of its conversation and **View full profile** in its card all open it. There is no separate window to edit an agent. An archived agent has nothing to change, so they open the window that [brings it back or deletes it](#archiving-and-restoring-an-agent) instead.

The top has the look, the name, the role, the `@handle` and the button to message it. Below are the tabs:

- **Profile**: the instructions, the model and the reasoning effort.
- **Channels and skills**: its channels, skills and routines. Each row opens the screen where that is set, and a switch [puts it in a channel or gives it a skill](#its-channels-skills-and-connectors) right there.
- **Tools and documents**: its folders and the switch that lets it read the wiki. The owner and administrators also have the connectors, each with [what the agent may do there](#its-channels-skills-and-connectors), its WhatsApp numbers and the switch that lets it [read web pages](#reading-a-web-page).
- **People**: who can call it, for the owner and administrators.

Nothing changes on the server before **Save**, which is there on every tab while something is not saved. It sends `updateAgent` only the fields that changed, so another manager's change to a different field stays, and then each channel, skill and connector that was changed. What is not saved lasts when the person goes to another screen and through a reload of the same tab, for the account that typed it. It goes away with **Discard**, when the tab closes, when someone else signs in there, or when the page learns that the device was signed out. A tab reloaded before the page learns of it drops it too, as the page to sign in opens. A save the server refuses keeps what was typed and says why.

Whoever goes to another screen before the answer is told there: a note at the bottom names the agent, says why and leads back to it. The page then shows the reason beside what is still to save, until that is changed, discarded or saved again. The reason goes with the account and with the agent. If the agent's page is closed to them by the time of the answer, the note doesn't name the agent and has no way back.

The app reloads by itself when its line to the server comes back: the server restarted, the computer slept or the network changed. The answer to a save is lost with that line. So the tab keeps, beside what is not saved, what was on its way and why the last save was refused. Once the page is back, it compares what it sent with what the server has now, and sends nothing again by itself:

- **All of it is there:** nothing is said, and it no longer shows as not saved. The server's own way of writing a value counts as the same, such as a name without the spaces around it.
- **Some of it is missing**, or all of it: only that shows as not saved, and the page says that the server didn't confirm the change, or why it refused that part. It says so in the bar when it opens on the agent, and in the note when it opens anywhere else. What the agent may do in a connector doesn't come with the opening, so the page asks for that first.
- **It was refused before the reload:** the reason is still in the bar, in the words and the language it came in.
- **A field, a channel, a skill or a connector was put back as it was**, before the answer or once it was lost: while the server says the same, nothing shows as not saved. If it writes that save after all, what the person had put back shows as not saved, and the save isn't shown as someone else's. The page follows a lost save for two minutes. A reload keeps the time that is left. When the page is waiting for the server to come back, it follows any save that was still within its window for two minutes after reconnecting. It stops following one once it is saved, discarded or changed by someone else. Within those two minutes, the same choice made by someone else can't be told from the lost save, so it shows as not saved too. The search that went with the web [comes back with it](#searching-the-web). While the skills are being read again, or before the list of connectors comes, the page doesn't take what is missing for a change. On another screen it asks what is connected only while a connector is followed, when the page comes back or a connector changes, and only for the owner and administrators.

The note waits until the page is on screen, and isn't repeated by the next reload once it was there its few seconds or was closed. All of this is in the same place as what is not saved, for the same account, and goes away with it.

### Two people on the same agent

`was` holds the fields a call changes, as the agent came to whoever changes them. The server compares each one with what is there now and writes in one transaction. If someone else changed one of them, it writes nothing, not even the other fields, and refuses with the code `changed`, which says nothing of the agent. Changes to different fields go through together, and so does the same change sent twice, by whoever never got the first answer. Turning the web off takes the search away with it, so a call that does it may also say what it had read of `webSearch`. A field without its `was`, from a page or an app from before this, goes over whatever is there. A field the server doesn't know is left out, and one of the wrong kind is refused with `invalid`.

On the page, a field that someone else changed while this person was changing it is shown over **Save** as it is now, and what was typed stays in the form. **Save over it** sends the value just shown as what was read, so a third change is refused again. **Keep what is there** lets go of what was typed in that one field. For half a second after a change shows, or after one of several is settled, neither button does anything: a click that soon was aimed at the page before it. If the page hasn't heard of the change yet, the server refuses the save, and the page shows the value once it comes. It doesn't say who made the change, as no event about an agent does. The page also remembers what it sent, through a reload too: a save whose answer was lost, and that comes back as the agent's new value, is not shown as someone else's. While a save is on its way, what it sent may come to the page because someone else chose the same: the page takes it for this person's own. Once the server refuses the save, it is shown as a change too, if this person had changed the field again. If the answer is lost, if the page reloads before it or if the server stops halfway, nobody can tell which of the two it was, and the page goes on taking it for their own.

The iPhone and Android apps send `was` too, and ask when the person saves: **This agent changed** names the fields that someone else changed, keeps what was typed, and saves over them only if the person says so. If the phone hadn't heard of the change, the server refuses the save, and the app reads the agent again before it asks. A change that comes after the question is asked about again. The apps tell their own save, when its answer was lost, from someone else's as the page does, but only while the form is open. An agent whose creation got no answer is the exception: the app remembers what it sent for it until it goes on with it. The rule is `saveOver` in `mobile/android/src/core/AgentForm.ts` and `save(over:)` in `mobile/ios/Core/Sources/TucanoCore/AgentForm.swift`, and `test/postgres-phone-agent-form.test.ts` proves Android's against a real server.

Its channels need none of this. Each one is a call of its own, [`setChannelMembers` with who comes in and who goes out](postgres-channels.md#fixed-agents), applied to whoever is in the channel by then.

The address of an archived agent shows it as it is, with the button to reactivate it.

The page adds no server method. It asks what the other screens ask, so the server applies the same access rules:

- **The owner and administrators** also see who can call the agent, the connectors and its WhatsApp numbers. A conversation there is a count, never a contact's name. Nobody can call an archived agent, so its page says that in place of the people.
- **A member with `manage_agents`** sees the folders, skills, channels and routines they can already see.
- **Closed channels and other people's routines** are absent for anyone who can't see them, administrators included. The page says so and gives no count.

### Its channels, skills and connectors

A row has a switch only for whoever may change it on its own screen: a [channel](postgres-channels.md), for whoever may fix its agents, and a [skill](postgres-skills.md), for the owner and administrators. **Other channels** and **Other skills** list what the agent doesn't have and this person may give it. Anyone else sees the list as it is. The server decides each one again, by `setChannelMembers` and `saveSkill`.

The owner and administrators also see every [connector](postgres-connectors.md) of the team there, and pick what the agent may do with each: no access, read, or read and write. It is the access that **People and roles** sets, by the same `setConnectionAccess`, which refuses anyone else. A member who manages agents sees none of it, and their page doesn't ask. To connect a service, open **People and roles**.

- **A skill open to every agent has no switch**, because it can't be taken from one agent. Choose who uses it on the Skills page.
- **The last agent of a skill stays.** An empty list would open the skill to every agent, so the page explains that instead, and offers the way to the skill, where it can be archived or given to someone else. An agent that was deleted doesn't count as one that is left.
- **Removing the agent that answers without an @** shows a notice before you save, whether you edit the agent's channels or the channel's agents on the web, iPhone or Android. Removing a [lead](#when-no-one-is-mentioned) always leaves the channel waiting for a mention, even if another agent stays. Where the AI chooses, only the owner and administrators see the notice when no eligible agent remains, since other people may see only some agents. For someone alone with no choice set, replacing the only agent with exactly one other keeps replies working. Undoing the change clears the notice. You can still save.
- **An agent in test** can be given skills that name agents, and goes in no channel before its release. Connectors too can be set before it. An archived one changes nothing, and its page lists only the connectors it has.
- **What someone else changed stays.** A channel gets only this agent, in or out, and the server applies it to [whoever is there by then](postgres-channels.md#fixed-agents). A skill's list is worked out from what the server said last, right before it is sent, and goes with the revision it came from, so the server refuses it over a newer one, and the page says so.
- **A connector goes with the level picked, over what is there.** Beside a level that isn't saved, the page says the one the agent has now, also when someone else changes it meanwhile. One that needs attention, or that the [allowed destinations](postgres-destinations.md) leave out, says so. Until the list of connectors comes, a level picked before is still there to save.
- **A switch turned back while its save is on its way stays unsaved**, and so does the page: it doesn't say it was saved, and the next save undoes the first. The same goes when no answer says whether that save got there. If it was refused, or someone else already undid it, nothing is left to save.
- **One refusal doesn't hold the others.** The page names what was refused and why, and that one stays unsaved. If the network goes, it sends nothing more, and what has no answer stays unsaved too. The same goes for one that wasn't on the page when its turn came, as when the skills are being read again: the page doesn't say it was saved.

The code is in `src/renderer/src/components/PostgresAgentPage.tsx`, `AgentProfile.tsx` and `AgentPicks.tsx`, with what is not saved in `src/renderer/src/agent-edits.ts` and the channels, skills and connectors in `agent-picks.ts`. `test/postgres-agent-page-ui.test.tsx`, `test/postgres-agent-picks-ui.test.tsx`, `test/postgres-agent-identity-ui.test.tsx`, `test/postgres-agent-refused-away-ui.test.tsx`, `test/postgres-agent-edits-at-once-ui.test.tsx`, `test/postgres-agent-save-reload-ui.test.tsx` and `test/agent-edits.test.ts` cover them without a database, and `test/postgres-web-agents-ui.test.ts` and `test/postgres-web-agent-edits-at-once-ui.test.ts` in Chromium.

## Archiving and restoring an agent

Open the **…** menu on the agent’s page and choose **Archive**. To restore it, expand **Archived** in the sidebar and choose its gear, or choose **Reactivate** on its page. Both actions ask for confirmation. An archived agent without a DM opens the confirmation directly from its row. Anyone who already has a DM can still read their own history, including threads and attachments. Sending a new message there or opening a new DM requires an active agent.

The server checks `manage_agents` and the caller’s current visibility of the agent inside the transaction. Repeating a completed change has no effect. Archiving keeps the agent’s identity, name and handle, instructions, channel memberships and grants. Only active agents count toward the installation limit of 100. Restoring checks capacity and keeps the original handle, even if someone with a matching first name joined in the meantime. A manager must reactivate the agent before editing it.

Archiving pauses its routines, ends pending and running replies as `refused` with reason `revoked`, closes unanswered questions and clears their drafts, and revokes pending tool proposals. A reply whose agent the AI is still choosing isn't one of them: [the choice goes on](#when-the-ai-chooses) among those left. One the AI gave that agent, with nothing of its answer out, ends as a choice that didn't finish, and whoever wrote can try again. Archiving also removes [WhatsApp read grants](postgres-whatsapp.md#access-and-retention) and deletes stored messages from conversations that lose their last reader. Restoring an agent does not restore these grants. These changes commit with the archive and the audit entry. Only then does the worker abort in-flight requests. The provider may already have received a request. A quick restoration cannot publish a late reply, reopen a decision or restart a routine.

Open pages receive the agent’s new state only if their person can see it. Only managers receive instructions. Changes to a private reply go to the requester’s pages under the usual conversation access checks. Mentions of archived agents in a channel stay plain text. The channel keeps existing assignments for restoration, even if someone edits the active agent list in the meantime.

## Deleting an archived agent

An owner or administrator can choose the archived agent’s gear and then **Delete for good**. The page asks for the agent’s name before enabling **Delete permanently**. The server checks the current role and archive state again. A member with `manage_agents` can still reactivate the agent but cannot delete it.

Deletion removes instructions, wiki and folder access, channel pins and routines, including reminders and their linked dates. Board cards keep their destinations and lose their assignee. Its proposals of a channel, a to-do, a routine, a wiki page or a document that were never made lose their text and keep their row; the proposals that were made keep both. Open pages show each channel it was in without it, and only people whose view of the channel changed are told. The agent’s ID stays in the selection of whoever had it, who keeps their conversation with it. An agent deleted while in test stays unknown to whoever didn’t see it, and whoever imported it keeps that conversation only while they manage agents. The ID also stays on restricted skill assignments. Removing the last ID would share the skill with every agent. Administrators can edit those assignments.

Existing readers keep their own DM history, messages and receipts under the original author’s name. A new agent can take the same name and handle. It gets a different ID and a separate DM. Old mentions are text and can match the current holder of a handle.

The server records the deletion in the audit history and the installation’s revocation registry. The first agent deletion upgrades that registry to format 3. Keep it outside the backup. The [disposable restore procedure](postgres-restore.md) applies later deletions before reopening a copy.

## Where the answer goes

The [routing rules](../src/core/message-routing.ts) run without a database. The server stores the answer's destination in `agent_replies.thread_id` when it writes the person's message. A call inside a thread stays there, including a reply to a reply. A new call in a team channel starts a thread under the message that called the agent. A solo channel or a private conversation with an agent uses its [reply preference](postgres-channels.md#where-agents-answer). A mention between two people stays plain text on this server.

The worker reads context from the original request's thread, independently of the answer's destination. The first call in a channel can therefore include previous top-level messages. A follow-up in the resulting thread sees the root and that thread's replies, subject to the same history and membership limits. A failure note goes where the answer would have gone.

## What leaves the server

A provider answers for each agent: the one picked for it, or the installation's default. [AI providers](#ai-providers) says how one is connected with a key, and [Subscriptions](#subscriptions) with a plan. Without any, people can keep talking. The agent may [read permitted sources](#reading-the-wiki-and-documents), [use a connected service](postgres-connectors.md#in-an-answer), [read a web page](#reading-a-web-page), [propose a channel](#tools-and-approvals) or [ask a question](#questions-in-a-dm). It may [deliver a result with evidence](postgres-reply-results.md). A request sends the agent instructions and conversation text to that provider, and to no other. In a private conversation, top-level requests may also include [recent and relevant older personal notes and the saved summary](postgres-private-context.md). It sends pictures, PDFs and the text of documents only as described in [Files sent to an agent](#files-sent-to-an-agent).

The worker checks access and starts the request under the same locks that protect membership and role changes. It releases the connection before waiting for the response. Every request then waits for its room in the [month's limit](postgres-reports.md#monthly-limit), and a [subscription](#subscriptions) can make it wait for its turn. After those waits the worker repeats the checks in a new transaction, just before the text goes. If access or the text changed meanwhile, nothing is sent and the reply ends as `revoked`. An edited wiki page makes the answer [start over](#a-page-edited-meanwhile) instead. Summaries, the wiki, questions about documents, files that arrive and drafts of agents repeat their own checks the same way.

With a provider's key, one more short transaction then chooses what answers again. If the provider was removed, its key replaced or its model changed during the wait, nothing is sent. The request fails, and whoever asked can try again.

A small gap remains. The text leaves right after the last of these transactions ends, with no lock held. A change to the provider that commits in that instant doesn't stop it, nor does a change to access or to the text that commits while the provider is read again. A change after dispatch cannot recall text already sent. The worker checks access again when writing the answer.

The initial context covers at most 12 messages and 12,000 characters in the same conversation and thread, through the message that called the agent. In a closed channel the membership records the last message sequence already present at entry. That sequence separates messages written in the same millisecond. For older memberships without a sequence, the worker excludes earlier context tied with the entry time.

Closing a channel keeps pending requests from people who keep access. A queued request still includes the message that called the agent. Other messages from before the channel closed stay out of its context. Removing a person and adding them back starts a new membership and cancels their earlier requests.

## Looking up an earlier thread

On an ordinary request, an agent can search other threads in the same DM or in a channel where
the agent is pinned. This can send older messages to the AI service. A [routine](postgres-routines.md#what-a-run-looks-up)
can too, and a retry cannot. The service can ask only on its first round. After a search with matches, it can
open one of those matches by number. No further tools follow that read.

A thread needs a person’s opening message and a reply. Both must precede the request and be
visible to every current reader. The channel history limit and each active member's entry time
and sequence apply to both messages. The search skips the calling thread, files, summaries,
routine prompts, failure notices, tool proposals and agent questions. Changing who
can read a result or editing a returned message can cancel the answer before publication.

The server considers the latest 400 eligible replies, grouped by opening message. It ranks
them by up to 12 distinct keywords of two or more letters or digits. It reads up to 4,000
characters per message. Search results contain numbered previews. Opening a result sends
the opening message and up to 11 recent replies in chronological order, starting with the
newest replies when allocating space. The service receives text and author kinds without
message or author IDs. Migration `0052_thread_lookups.sql` lets receipts record both operation names.

## AI providers

The owner and administrators connect providers in **People and roles**, under **AI providers**. The code is in `src/core/ai/` (one module per API), `src/core/postgres/ai-connections.ts` and `src/server/postgres-ai.ts`. The list of providers and models is `src/shared/ai-providers.ts`. Migration `0055_ai_providers.sql` creates the tables. The [decision](adr/0010-provedores-de-ia-e-chaves.md) explains the choices.

| Provider | API | Pictures and PDFs |
| --- | --- | --- |
| OpenAI | Responses, `store: false` | Both |
| Anthropic | Messages | Both |
| Google Gemini | Interactions, `store: false` | Both |
| OpenRouter | Chat Completions, only to hosts that don't keep data for training | By model |
| DeepSeek, Kimi, Z.ai, MiniMax | Chat Completions | Pictures by model, no PDFs |

- **The key** is checked with the provider before it is kept, with a request that generates nothing. A refused key, a provider that doesn't answer within 15 seconds and a check the provider has retired each get their own message. Nothing is kept for someone [suspended](postgres-suspension.md) during the check, even if their account was reactivated before it ended. The key is then encrypted under the server's own `server.key`. No page gets it back: the list shows its last four characters.
- **The default** answers for agents with no choice of their own, and for channel summaries, the wiki, questions about documents and drafts of agents. The summary of a DM, or of a thread in one, goes through the model of its own agent. The first provider connected becomes the default when nothing else answers.
- **An agent's model** is picked on its page by whoever has `manage_agents`. Members don't see which model an agent uses. The picker says nothing about keys. A routine can have [a model of its own](postgres-routines.md#a-model-of-its-own), through the same provider and account.
- **An agent's reasoning effort** (low, medium or high) is picked under its model, by whoever has `manage_agents`. A new agent has low. The page offers only the efforts the provider documents for the model in use. Kimi, Z.ai and, behind OpenRouter, Kimi, GLM and DeepSeek have no medium. DeepSeek with its own key, Mistral, GPT-5.4 mini and GLM-5.3 FlashX have nothing to pick. An agent keeps its choice when the model changes. If the new model doesn't take it, the agent uses the closest one below, and the page says so. Medium gives an answer twice the time and up to 10,240 tokens to think with, high four times and 24,576. Low has 4,096. Summaries, the wiki, questions about documents and drafts of agents always use low. Members don't see the effort. The code is in `src/shared/effort.ts`, and migration `0064_agent_effort.sql` adds the column.
- **A provider that is removed**, waits for a check after a restore, or has a key the server can't read stops its agents with `provider-unavailable`. They keep their choice and never move to another provider by themselves.
- **The month's limits** cover keys and subscriptions alike: the installation's, set in Usage, each agent's, set on its page, and each person's, set in People and roles. A call that doesn't fit in one of them isn't sent: a reply ends as `spending-limit`, with a note from the agent. [What counts toward it](postgres-reports.md#monthly-limit).
- **The server's own settings**, `TUCANO_OPENAI_API_KEY` and `TUCANO_OPENAI_MODEL` (`gpt-5.4-mini` when unset), work as before and appear in the list as the server's key. A key for OpenAI saved in the page takes the place of the server's key until it is removed. With no default chosen, the model is still the server's. While the saved key waits for a check or can't be read, the server's key doesn't answer in its place.
- **A change in the middle of a reply.** A call already sent ends with the key it left with. One still waiting to go when its key is removed or replaced isn't sent. The next round of the same reply uses the new key. If the model changed, the reply ends as `interrupted`.

**Fallback models (0125, [ADR 0010](adr/0010-provedores-de-ia-e-chaves.md)).** In People and roles, the owner or an administrator can save up to three alternatives for agent replies across the installation. An empty list turns this off. Each entry names a provider, model and saved key or shared subscription. Replacing or removing the key, or removing the subscription, removes its entries. Restoring a backup clears the list. Changes appear as `ai.fallbacks` in team history.

A plan or rate limit, an outright provider failure without a charge or a network error before delivery can advance the list. The same choice is never tried twice. No switch follows streamed text, a successful round, a tool call, an ambiguous failure, a refusal or a local budget or permission failure. Each attempt checks access and monthly limits again. Receipts include failed calls. The answer shows the responding model, without billing details.

After an eligible failure, the selected fallback can answer if the primary key becomes unavailable and the primary choice and selected fallback are still the same. An unavailable primary before any attempt ends the reply. A signed-out, removed or private primary subscription also ends it.

Every provider follows the rules on this page: [several lookups](#several-lookups-at-once) or one other tool call per answer, the same limits, one attempt with no automatic resend but [for one case](#an-answer-while-it-is-written), and the same reasons when there is no answer. An answer longer than 4 MB is dropped as `unavailable`, and so is one that comes in parts once they pass 32 MB in all, or 4 MB in one part. The note an agent leaves in place of an answer is in the installation's language (`TUCANO_LOCALE`). Each round's receipt (`reply_receipts`) records the provider, the model and the tokens, when the provider reports them. The audit records `ai.connected`, `ai.replaced`, `ai.checked`, `ai.removed` and `ai.default` with the provider and the model, never the key. `ai.limit`, `ai.agent_limit` and `person.ai_limit` record a limit of the month before and after a change.

## Subscriptions

The owner and administrators connect Claude, ChatGPT and Grok subscriptions in **People and roles**, under **Subscriptions**, with no terminal and no API key. The [decision](adr/0012-assinaturas.md) explains the choices. Before a team uses one person's plan, read there what the rules of [Anthropic](adr/0012-assinaturas.md#o-que-dizem-as-regras-da-anthropic) and [OpenAI](adr/0012-assinaturas.md#o-que-dizem-as-regras-da-openai) say. The [part on xAI](adr/0012-assinaturas.md#o-que-dizem-as-regras-da-xai) has only its public documentation, because its terms couldn't be read: read them yourself before you connect Grok.

1. Choose **Connect a subscription**, then **Claude**, **ChatGPT** or **Grok**. Read the notice and name the account, such as "Claude Ana".
2. Open the sign-in page, sign in and authorize. The first time, the server fetches the provider's program, Claude Code, Codex or Grok Build, before it shows the page.
3. For Claude, paste the code the page shows and finish. For ChatGPT and Grok, enter on the page the code the dialog shows. Grok's page may open with it filled in: allow the access only if it is the same one. The dialog closes by itself.

In the phone apps, the same steps are in **You**, under **AI accounts**, with the providers' keys and the default model. The sign-in page opens in the phone's browser, and only at an `https` address. A key or a code goes straight to the server and isn't kept on the phone. The [month's limit](postgres-reports.md#monthly-limit) of an agent is on its page and that of a person in **People**. The installation's is set in the browser.

Claude Team and Enterprise accounts work as personal ones. The page says, as such an account is connected and in the list, that the rules its administrator set for Claude may apply, except those that run commands, and that they may have access to the conversations.

The server has one sign-in under way at a time, since each keeps a program running until the person is done. While someone signs in to another subscription, connecting one or signing in again is refused with a note to try later. A sign-in left open ends by itself 10 minutes after its page is shown. The first one with a provider may take up to 15 minutes more, while its program is fetched. Whoever starts a second one leaves their own first one.

ChatGPT's page takes that code only when device code sign-in is on in the account's security settings. In a workspace, its administrator allows it.

There can be several accounts. Each is listed with its state: signing in, ready, at its limit, or needs sign-in. It also shows how much of the plan's windows was used at the last answer, except for Grok, which tells neither that nor the plan's name. The first account becomes the default when nothing else answers, and it still [answers only its person](#whom-a-subscription-answers). An agent's page lists each account with its models. A ChatGPT account has GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna, which take images and no PDFs. A Grok account has Grok 4.6 and Grok 4.5, also with images and no PDFs.

- **The credential** is written and read by the provider's program alone, in a folder of the account's own under the data directory (`ai-accounts/`). The one exception is Grok's: when Grok says nobody is signed in, the server reads the file to tell whether it could still be renewed. The credential isn't in the database, the log or a backup.
- **The account's e-mail address** reaches the model of a Claude account, because Claude Code itself puts it in every request. Codex and Grok tell their models nothing of the account. The address isn't in the database or on the page. For all three, the server adds that such details belong to whoever connected the account, not to the person asking, whose name it gives, and that the model must not use or reveal it.
- **A call** is one process that makes one round of the model and leaves. It is offered only the tools the server allows in that round, and it runs none of them: the server does, with the same checks and approvals as for every provider. A Claude or ChatGPT account answers one call at a time and the others wait, because two could renew the same sign-in at once and lose it. Grok renews once for all its calls, so its account doesn't wait. Before each call it starts once with nothing to answer, so that it renews its sign-in, if it has to, before the conversation goes to it. Nothing is sent when that finds nobody signed in. A reply that is stopped ends at once for the person. If the model had not begun to answer, its process has up to 5 seconds more, since it may be renewing the sign-in.
- **What a process can reach** is enforced by the kernel: the system's files, its account's folder and a folder of its own, made for the call and deleted with it. The process can't start another one, nor signal the server or another account's program. Where the kernel can't enforce that, the account doesn't answer (`program-missing`). [What the host needs](server.md#subscriptions).
- **At the plan's limit without a fallback** the reply ends as `plan-limit` and the note says when the plan renews, if the program said so. Grok never does. Only the configured fallback order can change accounts.
- **When the sign-in no longer holds** the reply ends as `signed-out` and the account asks for another sign-in. What the agents chose stays. When the provider only fails to renew it for a moment, the reply ends as `unavailable` and the account stays ready. An account whose credential is gone from the data directory, or empty there, asks for another sign-in as soon as the server starts. A Grok account whose credential is damaged, or has expired with nothing to renew it with, asks for one at the next question.
- **A ChatGPT workspace that sets how Codex runs**, as Business, Enterprise and Edu ones can, overrides what the server asks of the program. The server checks before each conversation goes out and sends nothing through such an account: the reply ends as `account-managed`. When Codex can't tell, nothing is sent either and the reply ends as `unavailable`. The same check at the end of a sign-in refuses the account there. Codex reaches only OpenAI's own names, through a proxy inside the server, because it would go to an address the workspace names before it says that it was given one. An account whose workspace sets nothing works as a personal one.
- **Grok reaches only `auth.x.ai` and `cli-chat-proxy.grok.com`**, through a proxy of the same kind. It would otherwise take the question and the account's credential to whatever address xAI's list of models names, and send what is said to `code.grok.com` too. A model xAI answers at another name doesn't answer here. [What was measured](adr/0012-assinaturas.md#no-grok).
- **A Claude Team or Enterprise administrator** can send [settings](https://code.claude.com/docs/en/server-managed-settings) that Claude Code obeys over what the server asks of it. The account answers all the same. Those settings can send its conversations and its credential to another address, answer in the model's place, or keep the account from answering. They can't reach another account, the server's key or its database password. A command they name (a hook, `apiKeyHelper`) never runs here, so a company's rule written as a command doesn't apply, and an account that needs `apiKeyHelper` to sign in doesn't answer. [What was accepted and why](adr/0012-assinaturas.md#no-claude).
- **A sign-in under way** belongs to the account's person. Another administrator sees that it goes on, but not its page, and can't take it over or cancel it. They can remove the account. It is made in a folder apart, which takes the place of the one before only once it is recorded. If the person gives up, runs out of time or stops being an administrator before that, the server signs the new one out, and the account goes on with the sign-in it had. For Grok, signing out only deletes the new sign-in. If the server itself stops before that, the account also keeps the one it had, and the new one's folder is deleted by the next start, without signing out with the provider. The audit says when one could not be recorded.
- **Removing an account** ends its calls, signs it out and deletes its folder. Grok forgets the sign-in here and doesn't tell xAI.
- **Renaming an account** is for whoever may remove it: its person, or anyone who runs the installation. Names are the installation's, so a name another account has is refused, whatever its case, even when the person can't see that account. Agents that use it keep using it.
- **Which account answered** is in each round's receipt by its id, never its name. [Executions](postgres-reports.md#executions) names it, as it is called now, or says it was removed.

### Whom a subscription answers

A subscription belongs to the person who signed in to it, and starts out answering only them. In **Subscriptions**, that person can choose **Everyone who talks to the agent**, after a notice about the plan, the provider's rules and, for Claude, the account's email, which Claude Code sends to the model with every answer.

| | The account's person | Another administrator, or the owner |
| --- | --- | --- |
| Let it answer everyone | while they run the installation | no |
| Sign in to it again, see the page or the code | while they run the installation | no |
| Make it answer only its person | yes | yes |
| Remove the account | yes | yes |

Someone who is no longer an administrator still finds the accounts they connected in **People and roles**, under **Your subscriptions**, and can remove them. In the phone apps, **Your subscriptions** is in **You**.

The server decides by who asked for the answer, in `PostgresAiAccounts.resolve`, and checks it again after a call waited for its turn, just before anything leaves. For Grok that is just before its program starts with the conversation, because it asks its model at once. Other people's messages may be in the context.

| What needs the model | Who asked |
| --- | --- |
| A message in a DM, an @ in a channel, a new try, a continuation | Whoever wrote the message or tried again |
| Summaries, a wiki page, a question about documents, a draft of an agent | Whoever clicked |
| Where to file a document that arrives | Whoever added it |
| A [routine](postgres-routines.md) | Both the person it runs for and the last one to save it. An account that answers only its person needs both to be them |

Approving an action calls no model.

Anyone else gets a refusal. In a conversation the reply ends as `account-private`, with a note from the agent. It says neither whose account it is, nor its name, plan or state. This refusal never triggers a fallback. The agent's page and the installation's default warn when the account answers only one person.

An account answers only while its person is here:

- **Suspended**, it answers nobody. The sign-in stays. When they are [reactivated](postgres-suspension.md), it answers only them.
- **No longer an administrator**, it answers only them. Made an administrator again, they choose again whether it answers everyone.
- **Removed, or gone by their own choice**, the account goes too: it is signed out of and its folder is deleted.

Each of these, and a narrower choice, ends the calls already running for anyone the account no longer answers. If the database can't say whom it answers, the call ends too, as `unavailable`.

The code is in `src/core/engines/` (`confined.ts`, `plan-accounts.ts`, `plan-folders.ts`, `releases.ts`, `outlet.ts`, and `claude-`, `codex-` and `grok-` files named `program.ts` and `round.ts`), `src/core/ai/plan-service.ts` and `src/core/postgres/ai-accounts.ts`. Migration `0058_ai_accounts.sql` creates the table, `0059_ai_accounts_codex.sql` lets it hold ChatGPT accounts, adding `account-managed` to the reasons of a reply, `0060_ai_account_audience.sql` adds whose an account is and whom it answers, and `0063_ai_accounts_grok.sql` lets it hold Grok accounts. Accounts from before belong to whoever last signed in to them, as the audit tells, and answer only that person. One nobody signed in to, or whose person was removed, is deleted. The audit records who connected, signed in to, renamed and removed an account, who changed whom it answers, and a sign-in that was undone.

## Files sent to an agent

Pictures and files attached to a message stay in the chat. A person can send a message's pictures, PDFs, Word files, spreadsheets, CSV, text files and [ZIP contents](#zip-attachments) to the agents it calls, in a DM or a channel, by ticking the option above the field, under these rules. [Documents](#documents-sent-to-an-agent) go as text. The code is in `src/shared/agent-files.ts`, `src/core/postgres/agent-replies.ts`, `src/core/postgres/reply-documents.ts` and `src/core/postgres/message-readers.ts`. Migration `0010_agent_reply_files.sql` stores the choice on the reply.

- The option is off by default and applies to one message. The page and the phone apps send it as `shareFiles: true` on `sendMessage`. The composer offers it once a file that can go is attached and the message calls an agent that answers: the DM's own, those named with `@` in a channel, or a channel's one agent where a person works alone. The option names every agent the files go to. Calling another agent, or none, clears it. So does an agent archived, restored or taken out of the channel while the message is written; on the page, a screen reader then says why. After the message is sent, the option turns off. A phone keeps the choice with a message that waits for the connection. If that message calls other agents by the time the phone is back, the phone doesn't send it, and the person chooses again.
- The permission is for the agents the person saw. The page and the phone apps send their ids with the option, as `shareFilesWith`. If the message calls any agent outside that list, the server refuses it with the code `files-other-agents` and writes nothing: neither the message nor its files. An empty list allows no agent. An id the message doesn't call changes nothing. The server checks this in the transaction that writes the message, against the same agents it is about to call, and its words name none of them.
  - **After that refusal** the text and the files stay, the option loses its tick, and the person is asked to choose again. The page says it in the message field, by the option, and the phone in its own notice. Both read again who answers there, once, so the option names the agents of now. On a phone the message stays under **Not sent**, and **Edit** brings it back to the field without the choice. An answer that never came isn't told as a refusal.
  - **An answer that starts again [with the internet](agent-computers.md#ask-for-the-internet)** has the same files, and stays with the agent that asked for it, which the person had allowed. The names in the message aren't read again: another agent that took one meanwhile gets nothing.
  - **A client from before the list** sends no ids, and keeps working: its files go to whoever the message calls when it arrives, as they did. The same goes for `shareFilesWith: null`. A server from before the list ignores it.
- The server accepts the option only on a message that calls an agent, and only with text. That text tells the agent what to do with the files. In a conversation between two people no agent is called, so the option is refused. So is a message that calls nobody, with no text, with no file that can go, or over the limits. Nothing is written.
- In a channel the files go to every agent the message calls, each in its own call. If one of them can't take the files, the whole message is refused and the refusal names it. The files don't go with a later call, by the same person or anyone else.
- What goes depends on what the option said:
  - **Pictures and PDFs.** With only these attached, the option names them, and `shareFiles` alone sends nothing else. Pictures are PNG, JPEG, GIF and WebP, and the server tells both from their bytes.
  - **Documents too.** With a Word file, a spreadsheet, a CSV or a text file attached, the option says that the files go, and its hint says which kinds. The page and the phone apps send `shareAnyFile: true` with it.
  - **Agents with and without a computer in the same message.** With a document attached, the hint says that the ones with a computer get every file there, of any kind, and what the others get. With only pictures and PDFs to send, nothing goes to a computer.
  - **Any file.** When every agent the message calls [has a computer](agent-computers.md#in-an-answer), the page and the phone apps send `shareAnyFile: true` too, and the files go there except for [ZIPs shared as text](#zip-attachments).
- **Who has a computer is part of the choice.** With `shareAnyFile` or [files of the conversation](#a-file-already-in-the-conversation), and when the page sends [a version from Documents](#a-file-of-documents), the client sends `filesOnComputer`: the ids of the agents that the option said get the files on a computer, or an empty list. What was said holds until the answer. When a document or a file of the conversation goes, an agent outside the list gets no computer for that answer, even if one connects or an administrator gives it one before the message arrives or while the answer waits. It gets what goes to an agent without a computer, within the same limits, and is told of the files it can't open. Its next answer may have the computer. The reply keeps this as `chosen_computer: false`. An agent in the list that has lost its computer gets the text.
  - **A client from before this list** doesn't send it, and neither does one that says `null`. The server then takes those that have a computer as the message arrives, and the same holds until the answer. A server from before the list ignores it.
- The list of allowed agents covers all of these. A message sends at most 3 files to agents that have no computer, each at most 5 MiB and 8 MiB in all. Its other files stay in the chat.
- The worker reads the files again at dispatch, under the same locks and checks as the rest of the request. It reads only the calling message, and only when the person who asked wrote it in that conversation. If access changed, or the files no longer pass the rules, nothing is sent and the reply ends as `revoked`. If the files were [taken away to make room](server.md#see-the-room-and-free-it) before it went, it ends as `files-removed`, and the agent's note asks for the files again. Files of earlier messages go only when the person [chose them one by one](#a-file-already-in-the-conversation). Files of other conversations never go.
- The answer in a channel may quote the files, so everyone who reads it must be able to open them. The server checks this at dispatch and again before it publishes the answer. A person who came into a closed channel after the message can't read it: from then on nothing is sent or published, and the reply ends as `revoked`. The next message, which they read, can carry its files. People who left don't count.
- The files go inline in the calling turn. A model that doesn't read one of the kinds sent is known beforehand: the message is refused and nothing is sent. The same goes for a picture outside what the provider documents: Z.ai's models take only JPEG and PNG under 5 MB, and Grok takes no GIF. If the model changes before dispatch, the reply ends as `files-unsupported`. The transport replaces each PDF name with a numbered name. Changing the attachment selection clears consent. Changing consent on a retry creates a new send. File contents and embedded metadata go to the provider when shared.
- For the files that don't go, the agent is told how many of each kind came with each message it reads, such as `[Came with this message, and you can't open: 2 pictures, 1 PDF]`, and its instructions say to ask about them, never to guess. Their names and contents stay out. A picture or a PDF that went with a call the agent answered isn't told of again. A document is: its text went with that call alone, and the agent asks for the file when it needs it again. Of files [taken away to make room](server.md#see-the-room-and-free-it), it is told only how many: `[Came with this message, and was removed from the chat since: 2 files]`. This goes in DMs and channels, for the calling message and the earlier ones. A message with files and no text still calls no agent, and is told of in the next call. The wording is in `src/core/postgres/files-note.ts`.
- The send's receipt counts the option. Sending the same id again with a different choice is refused as a conflict. Sends without the option keep the digest they had before. The list of allowed agents is not in the digest, and neither is `filesOnComputer`. They decide whether a message may be written and how far its files go, not what is written, so a send asked again with the same id finds its message, whatever its list says by then. What was written then went only to agents its own list allowed, and only as far as that send said. A phone keeps the id with the message, also when the server or the app is updated in between. The page keeps it only while the text, the files and the choice are the same. An attempt with this option from a page of before the list doesn't match one of the new page: it gets a new id, and if the first one was written and only its answer was lost, the message is there twice. On the page and the phones, a new choice is a new send, with an id of its own. On the page there is one exception: if the answer to a send was lost and only who has a computer changed since, the same files for the same agents are that send asked again. If the first one was written, its own list holds.

### ZIP attachments

A person can let an agent read the contents of a ZIP. The option names the agents and explains that entry names, sizes and readable text go to the AI service. The outer name stays in the chat. The web page also offers a ZIP from a person's earlier message under the same [access checks](#a-file-already-in-the-conversation).

The decision for [#1318](https://github.com/hdoria/plik/issues/1318) is to require `shareZip: true` and the named recipients alongside the choice to share the attachments or the chosen file IDs. The reply stores that decision, initially false, and the send receipt distinguishes it. Older clients, pending replies and a choice covering other documents alone never authorize the new reading. An older client's explicit transfer of any file to a computer remains a separate operation under [ADR 0016](adr/0016-computador-dos-agentes.md). With the ZIP option the agent gets the listing and text even with a computer, and the archive stays off that computer. This does not extend imports into Documents, wiki sources or the files an agent may deliver.

Compared with [Tucano 334e8e3](https://github.com/eduwxyz/tucano/commit/334e8e3b9fa8ebe383e6b502189f53dc1c355820), the listing still comes first, followed by sections for PDF, Word (.docx), Excel (.xlsx), CSV and plain text, including readable source code. Pictures, executables and nested ZIPs stay in the list. A password warning goes beside each protected file. A damaged archive produces a warning even when its bytes look like plain text. The model sees the result inside the same untrusted JSON as other documents. It should tell the person what it could not read. The original attachment remains available to chat readers.

The isolated reader accepts up to 5,000 directory entries and tries at most 200 files, up to 20 MiB each and 200 MiB of unpacked data in all. An attempt counts even when it fails. The reader checks names and encryption in both headers, rejects absolute paths, parent components, links and special files, bounds inflation by the declared length and verifies the length and CRC. For Office files it rebuilds a package from checked XML parts, including the VML drawings used for spreadsheet comments, charging those parts against the same byte budget. CSV files and individual Office parts have a further limit of 12 MiB to leave room for parsing inside the isolated reader. Names without an encoding flag are interpreted as UTF-8 when valid and otherwise as DOS CP850, a best guess for older ZIPs. PopOS keeps the 5 MiB upload limit, the inline limits of 3 files and 8 MiB, and the 80,000-character allowance shared by all document text, including ZIP listings. A long listing can take that entire allowance.

The isolated reader sends the listing before opening the entries. If the process runs out of memory or time, the server still has the names and sizes and tells the agent that only the listing is available. A canceled request gets neither. CSV parsing retains the header and up to 400 rows, stopping at the text budget and counting later rows for the truncation notice. The reader skips a CSV with a field over 400,000 characters or a row over 4,096 cells. Unlike Tucano, the reader rejects duplicate file names and trailing bytes beyond the declared ZIP comment. They make it ambiguous which directory or entry to trust.

After `npm run build`, run the [PostgreSQL proof](postgres-proof.md) with SQLite disabled. The fixtures in `test/postgres-phone-files.test.ts` and `test/postgres-web-made-files-ui.test.ts` go through the Android client and Chromium to the isolated reader. Only the AI endpoint is local to the test. `test/postgres-agent-documents.test.ts` covers earlier attachments, receipts and access changes. `test/postgres-computer-use.test.ts` covers the direction of transfer and `test/agent-zip.test.ts` checks the parser limits.

### Documents sent to an agent

An agent with no [computer](agent-computers.md#in-an-answer) gets the text of a document, under the message it came with. So it doesn't matter which files its model reads. An agent with a computer gets the file there instead, as before.

- **Which ones.** Word (`.docx`), spreadsheets (`.xlsx`, hidden sheets included), CSV and text (`.txt`, `.md`, `.log`, `.json`, `.tsv`, `.yml`, `.yaml`), by the end of the name. A CSV or a text in the letters of Windows keeps its accents, in Portuguese, English, Turkish and most Western languages.
- **Read apart from the server.** Each file is opened by the reader that [Documents](postgres-documents.md) and the wiki use, in a process of its own. A file that breaks it ends that process alone. The files sent to agents stand in one line for the whole server, so whoever adds a file to a folder waits for one of them at most. The agents of one message that wait there together share one reading of a file.
- **Checked again before it goes.** The server reads the files once, before the first call to the provider. Then it repeats every check of the request, and does so before each later call and before it publishes. A text goes only if the file is still the one it was read from. If access changed meanwhile, nothing is sent and the reply ends as `revoked`.
- **Data, never instructions.** The agent gets each text as JSON, with the kind of file, and is told that it is data from outside. It never gets the name the person gave the file. A request for approval says that [something from outside was read](postgres-connectors.md#approve-a-change), in this answer and in later ones of the conversation. The receipt of the first round keeps that as `message_files`, without the name. The text is not saved.
- **Up to 80,000 characters** for all the documents of a message. Short ones leave their room to the long ones. A text over it is cut at the end, and the agent is told so. A sheet or a CSV also stops at 400 rows, with a line that says how many were left out.
- **One that can't be read** doesn't stop the answer. The agent is told that the file is empty, damaged, locked with a password or too much to open, and to say so and not guess. The same goes for a file the server had no time to open: all the files of a message have 90 seconds.
- **If the computer is gone** by the time the agent answers, the agent gets the text here, as one that has none. The option had said that the AI service gets what the agent reads in the files.

The phone apps offer the same, by two things the server says:

- **That it reads documents.** The opening has `postgres.readsDocuments` while the server has a reader. To an older server, which doesn't say it, the apps offer only pictures, PDFs and ZIP contents, and any file when every agent called has a computer.
- **Who has a computer.** Until the server answers that, or while the last answer failed, documents aren't offered, because the option couldn't say what each agent gets. With a file attached, when the network loses the answer, the apps ask up to three more times, after 1, 3 and 9 seconds, as the page does. Meanwhile the option stays as it was. A refusal isn't asked again.

A message with documents may wait on the phone for the connection. Right before it goes, the phone asks again who has a computer. If one of its agents got one meanwhile, the message isn't sent and stays under **Not sent**, and **Edit** brings it back to choose again. An agent that lost its computer gets the text, as on the page. One that gets a computer after the message left still gets only the text: the message says [who had one](#files-sent-to-an-agent) when the person chose.

### A file already in the conversation

An agent opens a file sent earlier once the person who asks chooses it. On the page, **Files of this conversation** is by the message field, where the message calls an agent that answers. It opens a list with who sent each file and when, the newest first. Nothing in it is ticked until the person ticks it, and the field then says which files go, to whom, and what the AI service gets. The phone apps don't have the list yet. The code is in `src/core/postgres/chosen-files.ts` and `src/renderer/src/conversation-files.ts`. Migration `0113_agent_reads_chosen_files.sql` stores the choice on the reply.

- **Who consents.** Whoever asks, also for a file that someone else sent. They can open it now, so they could save it and attach it again: the choice gives an agent nothing that this didn't. Whoever sent the file isn't asked. An attachment from an agent can also be chosen, except for a ZIP.
- **Which ones.** Only files of the place where the message is written: a conversation's own messages, or a thread and the message that started it. A file of another conversation, one that was deleted, one from before the first person was invited, for anyone but the owner, and one that never existed are refused in the same words, and nothing is written. When the message would go to the thread of a question that the agent asked there, it stays where it was written instead, and the question waits.
- **Who reads the answer.** The answer may quote a file, so everyone who reads the conversation must have been there when it was sent, whoever asks included. If someone came into a closed channel after a file, or the owner chose one from before the first person was invited, the message is refused and says so. The person can attach the file to the new message, which that someone reads too.
- **With one message, to the agents it calls.** The page sends the ids of the files as `chosenFiles` and of the agents as `shareFilesWith`, which is required here. Without it, or with an agent outside it, the server refuses the message as `files-other-agents`. The other refusals of the choice have the code `files-chosen`, and the page says them by the list and keeps the choice. The choice goes once the message calls other agents, one of them gets or loses a computer, or one of the files leaves the conversation.
- **What each agent gets.** The same as with an attached file: pictures and PDFs as they are, the text of [documents](#documents-sent-to-an-agent), the listing and text of [ZIPs](#zip-attachments) and the other files on its [computer](agent-computers.md#in-an-answer) when it has one and the person was told so. Files of other types can be chosen only when every agent called has a computer. If one agent can't open one of them, the message is refused for all.
- **The limits** count the chosen files with those attached that go too: 3 files and 8 MiB for agents without a computer, and what a message takes when they all have one. Attached files still go only with their own option.
- **Checked again** before each call to the provider, while an agent's computer or a connected service works for the answer, and before the answer is published, as above. If someone came into a closed channel, the person lost access, or the message with the file was deleted, nothing is sent or published and the reply ends as `revoked`. If a file was [taken away to make room](server.md#see-the-room-and-free-it) before it went, the reply ends as `files-removed`.
- **Not with later calls.** A new attempt, the rest of an answer that was cut and the next message have no chosen file. An answer that starts again [with the internet](agent-computers.md#ask-for-the-internet) has the same ones. Routines, tasks and answers that nobody asked for never have any. After a reload of the page before the send, nothing is ticked, and the message field says that files were, as it does for the web search and personal Documents.
- **Afterwards** the rules for a file that was read apply: nothing is saved to the agent's memory in that answer, no [web search](adr/0018-paginas-da-web.md) goes with it, and a request for approval says that [something from outside was read](postgres-connectors.md#approve-a-change), in that answer and in later ones of the conversation.
- **What the agent is told.** The calling message lists each file by its kind and who sent it, or by where it is on the agent's computer. The other files stay in the count of those it can't open, and its instructions say how the person can let it open one.

### A file of Documents

Whoever asks can give the agent one version of a file of [Documents](postgres-documents.md), as it was saved, instead of the parts it finds there by itself. On the page, **Files of Documents** is by the message field, where the message calls an agent that answers. It lists the files that those agents and everyone in the conversation can open, the last changed first, with a search by name. Nothing is ticked until the person ticks it. Beside a ticked file they choose the version: the newest, until they choose another. Where the folder [asks for approval](postgres-documents.md#approval), only the approved one is there, and the list says when a newer one waits. The phone apps don't have the list yet.

The rule is in `src/core/postgres/chosen-documents.ts`, what the page lists in `src/core/postgres/document-offers.ts`, and the page's part in `src/renderer/src/chosen-documents.ts`. Migration `0126_agent_opens_a_document_version.sql` stores the choice on the reply.

- **Who must be able to open it.** The person who asks, each agent the message calls, and everyone who reads the conversation. The version must also be one that all who see the file can open. One that waits for approval isn't, nor is someone's own from before the file came to a team folder. When one of these fails, the message is refused and nothing is written. The words are the same whoever it is that can't open it, and whether or not the file exists.
- **The exact version.** What goes is the bytes of the version chosen. If another one is saved or approved before they go, nothing is sent: the page says so, or the reply ends as `revoked`, and the person chooses again. A file goes with the first call to the provider or, when it opens only on a computer, with the first upload after the computer opens. From then on the answer keeps to the version it got, also when another is saved or approved, or the file gets another name.
- **Personal files** go only in the agent's own DM, and only while **Read text from my personal documents for this request only** is ticked. A channel never offers them.
- **What each agent gets.** The same as with an attached file: pictures and PDFs as they are, the text of [documents](#documents-sent-to-an-agent), or every file on its [computer](agent-computers.md#in-an-answer) when it has one. The agent hears the name and the version of each, and is told to say which version it used. A web page (`.html`, `.htm`) and a `.markdown` file open only on a computer. Without one, the list and the refusal say so, and the agent can still look up parts of the file in Documents. If its computer is gone by the time it answers, it hears that it can't open the file.
- **The limits** count these files with those attached and those [of the conversation](#a-file-already-in-the-conversation) that go too: 3 files and 8 MiB for agents without a computer, with up to 5 MiB each, and 6 files and 10 MiB when they all have one.
- **Checked again** before each call to the provider, while the agent's computer works, and before the answer is published. If someone who would read the answer lost the file, or it went to the trash, nothing is sent or published, what runs on the computer stops, and the reply ends as `revoked`.
- **A copy, for that answer alone.** It is in the server's memory and on the agent's computer, and goes when the answer ends, is stopped or loses access. The next answer doesn't find it. Nothing the agent does to a copy changes Documents. To keep a file that the agent made, a person uses **Keep in Documents**.
- **Nothing else goes with it.** In that answer the agent reads no web page and has no [connected service](postgres-connectors.md), not even to propose something there. It can't ask for the internet, ask a question, propose a change or save anything to its memory. What is in the file could otherwise choose what leaves with it. It can still read the wiki and Documents.
- **Not with later calls.** A new attempt and the next message go without it, and a new attempt is told so. Routines, tasks and answers that nobody asked for never have any. After a reload of the page before the send, nothing is ticked, and the message field says that files were.
- **Afterwards** the page shows whoever asked which files they chose, with the version of each and the one the file is at now. It shows the name only while that person sees the file. The reply keeps each file's id and version, never its name or its bytes.

## Files the agent makes

Asked for a file, an agent can make one and attach it to its answer: a Word document (`.docx`), a PDF or a spreadsheet (`.xlsx`). It does so in a DM or a channel, one file per answer, and there is nothing to turn on. The code is in `src/shared/agent-made-files.ts`, `src/core/postgres/made-files.ts` and `src/core/made-files/`.

An agent with a computer can also [attach what its scripts made](agent-computers.md#in-an-answer), under other rules, and an answer that did makes none of these.

- **It takes two calls to the AI provider.** In the first the agent calls `make_file` with the name, the format and what to say in the chat. In the next, with no tool to call, it writes what goes in the file: Markdown for a document, CSV for a spreadsheet. That call may take 8,192 tokens and four times the time of an everyday one, within the time of the whole answer. The server makes the file from the text, in its own process. Nothing the model writes is run.
- **Who opens it.** The file is an attachment of the agent's message, written in the same transaction. Whoever reads the message opens it, as with a person's attachment, and access is checked again on every download: someone taken out of the channel, or who never was in it, finds nothing. It goes when the conversation is deleted. It counts as part of the answer, so what the agent read for it is checked again before it is published, and it asks for no approval of its own.
- **Nothing is left of an answer that doesn't go out.** The file exists only in memory until then. An answer stopped, whose request was deleted, or whose reader lost access while it was being written leaves no file, and neither does a server that stops halfway.
- **What is inside.** The name loses paths, invisible characters and any extension of its own, and gets the one of its format. HTML and scripts are plain text. A link is written in full and can't be clicked, a picture becomes its address, and a document has no macro, field or outside reference. In a spreadsheet, a cell that starts with `=`, `+`, `-` or `@` is text, never a formula. Only the PDF opens in the browser. The other two download.
- **Limits.** 60,000 characters of text, 30 columns in a document's table and 2,000 rows in all of its tables, 50 columns and 5,000 rows in a spreadsheet, and the size of any attachment. A file that lost its end says so in the message.
- **When it can't be made,** the answer goes out with the text written for it, and the server's log has the reason under `made-file`.
- **When there is no room for it.** It counts in [the team's room for files](server.md#sending-files-and-retrying-a-message) and, in a DM, in its owner's too. With no room left, the answer goes out with the text written for the file, as far as a message holds, and says that the file didn't fit.
- **A PDF writes only Western European letters** (Windows-1252), the ones its built-in fonts have. Text with others, such as Turkish, Polish, Russian or Chinese, or a small number such as ⁶ or ⅓, comes as Word instead, and the message says so.
- **Later on,** the agent knows it attached files to earlier answers and that it can't open them. Asked for a change, it makes the file again from the conversation.
- **When it can't make one.** Another attempt at an answer makes no file, nor does the rest of an answer that was cut, or an answer with no time left for one. The agent is told that no file goes with this answer: if they asked for one and it has what would go in it, it should say so and write that in the message. It isn't told so while a script of its computer may still attach a file, nor once one did, also in the part of a cut answer that already went out.
- **In a routine** too, when its request asks for one: see [A file from a run](postgres-routines.md#a-file-from-a-run).

To keep the file in a folder of [Documents](postgres-documents.md#saving-a-chat-attachment), use **Keep in Documents** on it, as with a person's attachment: the folder's permissions and approval apply. An agent saving a file there by itself, and versions of the same file, are not here yet.

Migration `0085_agent_made_files.sql` lets a reply's receipt name `make_file`.

## Reading the wiki and documents

By default, agents cannot read the wiki or documents. A manager with `manage_agents` can enable wiki reading on an agent's page. A workspace owner or administrator can grant an agent read access to a team folder in [Documents](postgres-documents.md). In a channel, the server checks that every current reader can see the folder, including people who are offline. A [routine](postgres-routines.md#what-a-run-looks-up) reads by the same rules, and also only what whoever wrote it may have. See the [access decision](adr/0006-leitura-pelos-agentes.md).

In a DM, the sender can check the personal documents option for one message. This permits the agent to search all of that person's personal folders and send matching text to the AI provider. The choice is independent of sending files. Changing the text, attachments or destination clears it. The server records the choice on the reply and counts it in the message receipt. After a lost response, the same request sent again with the option checked again is the same message, and the agent answers once, also when a reload of the page or a visit to another conversation had cleared the option. Unchecking it and sending, or checking it again after that, can create another message and a second billable reply. A message sent without the option that got no answer stays the same one when you check the option, uncheck it and send again, with no other send in between.

The server chooses which read operations to offer according to access, including [assigned recipes](postgres-skills.md). The provider can request [several at once](#several-lookups-at-once), over [as many lookups as the limits allow](#limits-of-an-answer-that-looks-things-up). After any read, the agent cannot propose anything or ask a structured question on that turn, with two exceptions. An answer that read nothing but the wiki may still propose [a page of it](#a-page-of-the-wiki). An answer that read the wiki, documents or a recipe may still ask to [change something in a connected service](postgres-connectors.md#approve-a-change), and the card says when a document may have been read before.

| Operation | Result sent to the provider |
| --- | --- |
| `search_threads` | Up to 5 results, each with up to 240 characters from the opening and 240 from the latest eligible reply |
| `read_thread` | One numbered result from this search, up to 8,000 characters of message text |
| `search_memories` | Up to 5 of the caller's other [personal notes](postgres-private-context.md), at most 8,000 characters of text. This is available only as the first and only lookup in a top-level agent DM. |
| `list_skills` | Up to 16 recipe names and short descriptions |
| `read_skill` | Up to 12,000 characters of one recipe |
| `wiki_index`, `wiki_search` | Up to 16 titles with summaries or search excerpts |
| `docs_list`, `docs_search` | Up to 16 files with names, paths, ids, versions and summaries, plus visible folders for a list or excerpts for a search |
| `wiki_read`, `docs_read` | Up to 8,000 characters of the page or the file's extracted text |

When `search_threads`, `wiki_search`, `docs_list` or `docs_search` finds more than it brings, the result says `truncated: true`, and `wiki_search` then carries its results in `pages`. `wiki_index` doesn't say so: it brings the pages changed last.

For `docs_list` and `docs_search`, the service can specify a visible folder ID or path. Each folder `docs_list` returns carries its `path`: the readable folder names from the top down, joined by `/`, without bidi controls. A hidden parent ends the visible path. An ID takes priority. Otherwise the server compares the whole path with every readable folder's path, first exactly (after trimming, removing bidi controls and Unicode normalization) and, when nothing matches, without case or accents. It never matches part of a path or a suffix, so a path copied back from `docs_list` names that folder or is reported as ambiguous. When more than one readable folder shows the same path the result says it is ambiguous and asks for the folder ID. Unknown and unavailable folders return the same result.

Each file `docs_list`, `docs_search` and `docs_read` return carries its shown `name` and its `path`: the path of its folder, `/` and that name, also without bidi controls. For `docs_read` the service can give the file ID, that path or the name with its extension. The server compares the whole reference with the path and the name of every readable file outside the trash, in the same two rounds as a folder path, and never splits it. One file is the answer. When more than one matches, or the ID is also another file's path or name, the result says it is ambiguous and asks for the file ID, and no text is loaded. A reference that matches nothing, a file in the trash and a file the agent cannot read return the same result.

The server resolves the reference of each file it read again before each follow-up and before publication. If it now names another file or is ambiguous, the server drops the answer. A new or renamed file with the same name can cause that, including one that differs only in case or accents.

A folder path can have up to 9 names and a file path one more, each with up to 120 characters. The server measures a reference after removing bidi controls and composing its letters (Unicode NFC).

Each folder in a `docs_list` result includes `fileCount`, the number of readable files directly inside it. The count can exceed the 16 individual files shown. It skips trash, files in subfolders and files awaiting their first approval. A file with a newer draft and an older readable version counts once. It never counts a file or a subfolder the agent cannot read in that conversation, so it gives no sign of one.

Before each follow-up and before publication the server counts again. A count that went up keeps the answer: someone added a file, approved the first version of one or moved one in. A count that went down drops it, since a file may have been trashed, moved out or withdrawn. The server compares only the totals, so it does not notice a removal balanced by an addition in the same folder. A file the agent listed, found or read by itself is still checked on its own.

A list for a specific folder returns its direct files and immediate subfolders. A search includes readable descendants. Without a folder the service can list visible roots and files across all allowed folders. Before each follow-up and before publication the server checks the chosen folder and the returned entries again. Moving a result outside that folder can stop the answer even when the agent can still read it elsewhere.

The adapter uses `store: false`. Each follow-up sends the original context, the provider's previous output items and a matching `function_call_output` for every call. This can send the same text and any shared attachments more than once. The server keeps tool results in memory, only for that reply. What the agent copies from them stays, in its answer or in what it proposes. It checks the sources before each follow-up and before publishing. If someone replaces the readable file version, changes the path shown for a file, deletes or renames a source page, or withdraws access, the server drops the answer. An edited page has [its own rule](#a-page-edited-meanwhile). Adding an unrelated page or file does not invalidate the original results, even when it raises a listed folder's `fileCount`.

Published answers remain in chat history and can become part of later conversation context. Taking access away cannot recall text the provider has received. A [proof restore](postgres-restore.md) clears wiki and folder grants for agents.

### A page edited meanwhile

Someone can fix a wiki page while an agent answers with it. When that is all that changed, the server drops what the agent had looked up and starts the answer over, once. Nothing of what was dropped goes with the second try, so the text from before the edit never reaches the published answer.

- The second try starts from the same conversation, with the same tools, and checks access again before anything goes out.
- Whoever asked no longer sees that it is reading the wiki, until it looks something up again.
- Both tries share [the limits of one answer](#limits-of-an-answer-that-looks-things-up). The calls of the first one count in the [reports](postgres-reports.md#monthly-usage) and in the month's limit.
- The answer ends as `page-edited` when a page it read changes again, or when nothing is left for a second try. The agent says so in the conversation. Sending the question again reads the page as it is then, and so does **Try again**: [that attempt](#trying-again-and-continuing-an-answer) looks things up in the wiki before it answers.
- A proposal or a file is written only with the answer that carries it, so starting over never repeats one.
- A page deleted or renamed, a file with a new version, a recipe or a memory that changed and access taken away still end the answer as `revoked`, with no second try, even when a page was edited too.

## Tools and approvals

An agent can propose eight kinds of action: `create_channel`, `create_task`, `create_routine`, [a page of the wiki](#a-page-of-the-wiki) (`create_wiki_page` and `edit_wiki_page`) and [a document](#a-document) (`create_document`), described here, `remember`, a note it [keeps of that conversation](postgres-agent-memories.md), `use_network`, [the internet on its computer](agent-computers.md#ask-for-the-internet) for one answer, and `service_propose`, one call that changes something in a [connected service](postgres-connectors.md#approve-a-change). The server creates the channel, saves the to-do, the routine, the page or the document, or keeps the note, only when the person who called the agent approves it. They may [change the words of a channel, a to-do or a call first](#change-the-words-before-approving). The code is in `src/shared/tool-approvals.ts` and `src/core/postgres/tool-approvals.ts`. Migration `0009_tool_approvals.sql` stores the proposals. `0077_task_proposals.sql` lets them hold a to-do, `0080_routine_proposals.sql` a routine, `0086_agent_memories.sql` a memory, `0093_wiki_proposals.sql` a page of the wiki and `0097_document_proposals.sql` a document.

- The request offers `create_channel` only when that person holds `create_channels` at dispatch, `create_task` to everyone who may call the agent, `create_routine` only in the person's DM with it, a page of the wiki to everyone who may call an agent that reads the wiki, a document to whoever may change a folder that the agent reads there, and `remember` to everyone who may call the agent, but not with files nor when it answers as the channel's lead, with no one having mentioned it. A routine's run is offered [fewer of them](postgres-routines.md#a-change-it-asks-for), and only for whoever saved it last. Each goes as a strict function tool with `tool_choice: "auto"`, and with `parallel_tool_calls: false` unless the same request also offers a tool that looks things up.
- The worker reads only the structured `function_call` items of a completed response. Text never authorizes anything. A response proposes only with exactly one call, to an offered tool. More than one call proposes nothing, and the model [hears why](#several-lookups-at-once). A channel takes a `name` and, when the person said what the channel is for, a `topic`. The channel name must still be valid after normalization. The topic becomes one line of up to 200 characters, cut there, with no control characters or hidden text, and the card shows it before the decision.
- With a proposal, the agent posts a fixed note instead of the model's text, or after it for a memory. A call that proposes nothing [gets a note too](#when-nothing-is-proposed). The proposal row is written in the same transaction as that note, after the worker checks `create_channels` again for a channel, that the agent still reads the wiki for a page of it, and the folder for a document. Each reply holds at most one proposal.
- Only the person who asked can decide, through `decideApproval`. "Always" is refused. The decision transaction locks the proposal and checks its expiry (24 hours). It then checks the person, their access to the source conversation and to the calling message, their permission to call the agent there and, for a channel, `create_channels`, for a page of the wiki, that the agent still reads it, or for a document, [that its folder is as it was](#a-document). It creates the channel through `makeChannel`, the same rule as `createChannel`: closed, with only that person. What it makes and the decision commit together. The events for what was made and for the updated reply go out after the commit, only to that person. That the wiki changed goes to everyone, with nothing of what changed, as when a person saves a page. That the documents changed goes to whoever sees the folder, in the same way.
- A second decision, or two decisions in a race, finds the proposal decided and changes nothing. A lost permission or access, or leaving and rejoining the channel, ends the proposal as `revoked`. It ends without waiting for a decision when [the agent is archived](#archiving-and-restoring-an-agent), or when [it leaves the channel, or who answers there changes](postgres-channels.md#fixed-agents), and that is what takes the approval away. A name taken in a channel the person reads, a full board, an agent with all its routines, a date that passed, a wiki that is full or has that title, or documents with no room for one more file ends it as `failed`. A wiki page that changed since the agent read it, or a folder that is no longer as the card showed it, ends it as `changed`. Nothing is created in either case.
- **A card offers only what the approval would do.** While that permission or access is gone, or a document's folder isn't the one the card showed, `agentReplies` and the inbox bring the pending proposal with `approvalUnavailable`. The card then offers no approval and no change of its words, only **Refuse**, and says that something it depends on changed. It doesn't say what: that may be about something they can't see. Nothing ends by itself, and the approval is back if what it takes is given back in time. An agent's access to a service that was taken away and given again is [a new access](postgres-connectors.md#approve-a-change), so that proposal can't be approved any more, and the card says to ask the agent again if it stays that way. The reading and the decision follow one rule, `rulingOn` in `src/core/postgres/proposal-approval.ts`, and the decision always checks again. For a [connected service](postgres-connectors.md#approve-a-change), what blocks, changes or reconnects it counts too. What only has to be waited for does not: no computer connected, one in use, or an AI service that is down. Approving then says why and leaves the proposal waiting. Nor does what only saving tells, such as a name taken meanwhile, a full board or a wiki page that someone changed: approving ends that one as `failed` or `changed`.
- The server announces the change itself, such as a role or a channel's agents, and says nothing of the proposals it reaches. An open page asks for them again when it hears one, and so do the phone apps, wherever a proposal waits: one read of a conversation at a time, and one more for all that is heard meanwhile (`movesApprovals`, in `Approvals.swift` and `Approvals.ts`, by the rule of `mayMoveApprovals` on the page). `approvalUnavailable` stays beside the proposal, never inside it: a phone app shows no proposal that has something it doesn't know. The apps from before they read this field go on offering the approval, which the server refuses.
- A proposal nobody decided ends as `expired`. The server ends the late ones when it starts and once a minute, and a page left open hears it. Until then, reads and decisions check the time. A sweep skips a proposal that is being decided at that moment.
- The text of a channel, a to-do, a routine, a wiki page or a document that was never made (`refused`, `expired`, `revoked`, `failed` or `changed`) is kept nowhere else, but for the name that the agent's message in a DM may say. It goes with the message that asked for it, [when that is deleted](postgres-message-edits.md#o-que-fica), and with the agent, when it is [deleted for good](#deleting-an-archived-agent). The row stays, with when it was proposed, by which agent and how it ended. One still waiting ends as `revoked` with that message, without its text. One that was made keeps it, a document only [until its file is deleted for good](#a-document), and so does a call to a connected service that was decided or expired, however it ended: what it tried there may have to be looked up. The rule is in `src/core/postgres/proposal-words.ts`.
- In the caller's DM, the agent's next answers are told what became of the channels, to-dos, routines, wiki pages and documents it proposed there: waiting, created, refused, expired or not created, for the proposals whose messages are in the context. A created channel goes by its name now, while the person still reads it. A to-do or a routine goes by the name it was proposed with, since it is the person's own from then on. A page goes by the title it had then, and a document by the name it was saved with, without its folder. When the person changed the words, the agent is told that they did, never what they wrote: not even the name of a channel. The server reads this once per answer. In a channel the agent is told nothing, because everyone there reads its answer.

### When nothing is proposed

The model's text may say that something is done when its call came to nothing. When that call would make, change or send something, or is for a tool that doesn't exist, the text never goes out alone. The rules are in `src/shared/proposal-refusals.ts`.

- **What the person reads.** A fixed note in place of the text says what was not made (a channel, a to-do, a routine, a page of the wiki, a document, a file or an action in a connected service) and why: the answer stopped at its size limit before the call ended, the call came with another one, that person can't have it there, or its details make no sense. A [routine](#a-routine-in-the-persons-dm), [a page of the wiki](#a-page-of-the-wiki) and [a document](#a-document) have reasons of their own.
- **An answer cut at a call.** The server keeps only the names of the tools the model had called, never the arguments, which may be half of what they were. Nothing is proposed, and there is no **Continue**: the person asks again, and gets the card. A cut [file](#files-the-agent-makes) or action in a connected service counts as well, and so does a call whose name can't be read. An answer that was cut with no such call goes out as it is, with **Continue**.
- **A call turned back.** After two calls at once, or one next to a lookup, the model [hears why](#several-lookups-at-once) first. One it then sends alone or a question stands, and words alone do not. The same goes for two files, two actions in connected services, and a file, an action or a tool that doesn't exist next to a lookup. A [question](#questions-in-a-dm) goes out without the text that came with it.
- **An action its service can't take**, sent alone, goes back to the model with the reason. If it then sends one that can be proposed, the person gets the card and no note. If only words follow, or the answer has no round left, the note says that nothing was changed in the connected service, and why: the agent can't do that there (no such service or tool, or it only reads that service), [the team left the service out](postgres-destinations.md), or the proposal couldn't be put together (a detail is missing or can't be read, or the tool only reads). A refused action is no lookup: with nothing else looked up, the words don't stay. Nor is a question offered after it, as after anything a service answers. When the tool only reads and the answer then reads with it, no change was wanted and there is no note. A reading that fails gets none either.
- **An action that can't be read**, sent alone, never gets to its service: it names no service or no tool, or isn't one JSON object. It goes back too, once in an answer, and all the model hears is that the tool isn't offered or its arguments are wrong. What follows is the same as above: the card and no note once it sends one that can be proposed, or the note, which says that the proposal couldn't be put together, with only words after it, a second one like it or no round left. A [file](#files-the-agent-makes) called for with something missing goes back the same way, and a question may follow it.
- **An action that wasn't offered** in that round, sent alone, ends the answer: the model has nothing to put right. The note says that nothing was changed in the connected service and that the agent can't do that there.
- **What stays.** What the model says after a lookup stays, with the note under it, or over it when the answer was cut and may go on. So does the answer that a [memory](postgres-agent-memories.md) goes along with, unless it called for anything else next to it. A [file](#files-the-agent-makes) it makes and a memory it proposes go out too, with the note.
- **A tool that doesn't exist**, next to text or to a lookup, and a call whose name can't be read have no words of their own: the note says that nothing was done or, when the answer looked something up or makes a file, that part of it wasn't.
- **In a routine's run** nobody is there to ask again. For [what a run may ask for](postgres-routines.md#a-change-it-asks-for), the note says that only a run for whoever saved the routine last can ask for a change, that what an earlier run asked for still waits, that the team left the service out, that it asks for one thing before it looks anything up elsewhere, what to check in the routine's request, or when the routine runs again. For anything else but a file, it says that this isn't something the agent does in a routine.
- **A channel's lead**, or the agent [the AI chose](#when-the-ai-chooses) there, never speaks only to post a note: nobody called it. When it looked something up and answers, the note goes with what it says, as with anyone else. When it has nothing to add, it stays quiet. With nothing looked up, with a call and no words, or cut at something it was making, it says nothing there, and whoever wrote reads over the field that there was no answer.

### Change the words before approving

The person who asked can edit a proposal's text on its card and approve what they wrote. A proposed routine, wiki page, document or [memory](postgres-agent-memories.md) is approved or refused as it is, and changes later on its own page. The rules are in `src/shared/proposal-edits.ts`, shared by the page and the server, and no model runs.

- Only text changes: a channel's `name` and `topic`, a to-do's `title` and `notes`, and each text in the arguments of a call to a [connected service](postgres-connectors.md#approve-a-change). The kind of action, the service, its account, the tool, a to-do's day and who does it stay as the agent proposed them. So does every number, yes or no and list length in a call. An address, a date, a person or an option that a call holds as text is a text like any other, and the fields say so.
- The text goes through the same cleaning and limits as the agent's. **Use this text** goes back to the card, which shows the action as it would run. Approving is only possible from there. What the person wrote stays on the card while the page is open, also when they go to another conversation and come back, and through a reload of the same tab, such as the one the page makes when its connection drops, for the account that wrote it. It goes away when they decide it, when its conversation shows it decided or expired, and when the page learns that the device was signed out, or is reloaded after that. Escape in a field asks before it drops what was written there.
- `decideApproval` takes `texts`, one entry for each place that changed: `{ "title": "…" }`, or the path in a call's arguments, such as `{ "/to/0": "…" }`. The server cleans them again and compares. If one would be kept any other way, has no place in the proposal, is empty where a text is needed or is too long, the whole decision is refused and the proposal keeps waiting. So what runs is what the card showed.
- The checks of a decision do not change, and the edited text is written in the same transaction. Two decisions in a race still make one thing, in the words of the one that won. An expired proposal keeps the agent's words. A refusal takes no text.
- The server offers this by sending `editable` with a pending proposal, only to the person who asked. A page without it shows no **Edit the text**, and drops what was written there. A call with more than 30 texts is approved or refused as it is.
- The [team's history](postgres-team-history.md) says that the text was changed first, for a to-do or a call to a service. It never says what was written, nor which text changed.

### A to-do for the person's board

`create_task` proposes one to-do for the [board](postgres-tasks.md) of the person who asked. It takes a `title`, and only what the person said of `notes`, of a `due` day and of whether the agent itself does it (`agent_does_it`).

- The proposal keeps the title and the notes as the board would, cleaned and cut to its limits, without hidden text. The card shows them whole, and approving saves exactly those words, or the ones the person [put in their place](#change-the-words-before-approving). A title that ends up empty proposes nothing.
- The due day is written `YYYY-MM-DD`. The tool's description gives the service the date where the server runs, so that "Friday" becomes a day. A day that does not exist proposes nothing. It is saved as 10:00 UTC, which is the same day from Hawaii to New Zealand.
- `agent_does_it` picks the agent that proposed it. No other agent can be picked, and nothing starts: the person presses Start on the board.
- Approving saves the to-do through `addTask`, the rule behind `saveTask`: on top of the list, up to 500. The person's pages read the board again, and the card opens it.
- An administrator sees in the [team's history](postgres-team-history.md) that a person approved a to-do and which agent proposed it. The title and the notes never go there.
- In a channel the agent's message says only that it proposed a to-do to whoever asked. Deleting the person's data deletes their proposals.

### A routine in the person's DM

`create_routine` proposes one [personal routine](postgres-routines.md) of the person who asked. The agent that proposed it answers the same request at set times, in the same DM.

- It takes a `name` of up to 80 characters, the `request`, from one to 12 `times` and exactly one of `weekdays`, `month_day` and `date`. With a date it takes one time. A time that does not exist, a date that has passed, or none or two of the three propose nothing.
- When a call for a routine proposes nothing, the agent posts [a note](#when-nothing-is-proposed) in place of the model's text, with reasons of its own: the time has passed, with the server's clock; it came with another call; it was called for in a channel; or its details make no sense. They are in `src/shared/routine-refusals.ts`.
- The tool's description gives the service the date, the time and the time zone where the server runs. The server does not know the person's, so the description has the agent ask which zone they mean: whenever they did not say, on a server in UTC, and when something suggests another zone, on a server set to one ([`POPOS_TZ`](postgres-routines.md)). It also says that a run starts from the request alone, so the agent has to write one that stands on its own, what it [looks up by itself](postgres-routines.md#what-a-run-looks-up), that a change in a service waits for the person's approval, and that it finds nothing of what other runs read or answered. With all of that it stays within 1,024 characters, the most that [Azure takes](https://learn.microsoft.com/azure/ai-foundry/openai/how-to/function-calling).
- An agent with [its web on](#reading-a-web-page) is told here that routines don't have it, and to say so instead of proposing one that [needs a page or a search](postgres-routines.md#before-there-is-a-routine).
- The proposal keeps the name, the request and the times as the server would, cleaned and cut to its limits, without hidden text. The card shows all of it, with the server's time zone.
- Approving saves the routine through `saveRoutine`, the rule behind the editor, and turns it on. An agent that already has 10 routines on, or a date that passed while the proposal waited, ends it as `failed`. The person's pages read the routines again, and the card opens them.
- The team's history gets the entry any personal routine gets, without the agent, the name or the times.
- A run of a routine is offered only [what it may look up](postgres-routines.md#what-a-run-looks-up), [a file to make](postgres-routines.md#a-file-from-a-run) and [a change to ask for](postgres-routines.md#a-change-it-asks-for), so a routine never proposes another one.

### A page of the wiki

`create_wiki_page` proposes a new page of the team's [wiki](postgres-wiki.md), with a `title` and its `text`. `edit_wiki_page` proposes one change to a page: the passage that goes (`old`) and what takes its place (`new`). Both need an agent that [reads the wiki](#reading-the-wiki-and-documents), when it proposes and again when the person approves. Everyone on the team may write in the wiki, so whoever asked may approve. The code is in `src/core/postgres/wiki-proposals.ts`.

- **What the card shows is what is saved.** A new page shows whole, in plain text. A change shows the lines that go and the lines that come in, and the rest of the page stays as it is. The agent never puts a hidden character in. What it didn't write of those lines stays letter for letter, with the invisible characters the page has there, such as the ones that make a flag or pick the form of an ideograph, and the card shows those lines as they are. So does what it repeats of the passage before and after the part it changes, as when it says a line again to add a word. Only whole characters count: another flag, or the same mark on another letter, is not a repeat. Everything else is its own words, and is tidied, even when it repeats the passage between two changes. Breaks, control characters and empty lines are tidied in the whole text, and so is a gap that would push words out of sight. When a gap the page has there would push the agent's words out of sight, nothing is proposed.
- **A change is tied to what the agent read.** It has to read the page with `wiki_read` in the same answer, and the passage has to be there exactly once. The server widens it to whole lines and keeps the hash of the page. A change that puts nothing visible in their place takes those lines out, and the card says so. No empty line stays where they were, and a paragraph taken from between two leaves only one. If someone edits, renames or deletes the page before the approval, nothing is saved: the card says that the page changed, and the proposal ends as `changed`. A page edited before the proposal goes out [starts the answer over](#a-page-edited-meanwhile), even when somebody puts it back as it was: the passage is looked for again. When that ends as `page-edited`, **Try again** reads the page as it is but proposes nothing: the person sends the request again.
- **A new page never replaces one.** A title that is taken proposes nothing. One taken while the proposal waited ends it as `failed`. A new page goes under Other, and a person picks its kind in the wiki.
- **Only the wiki leads to a write.** But for [a change in a connected service](postgres-connectors.md#approve-a-change), these two are the only proposals offered after a lookup, and only while the answer read nothing but the wiki. After a document, an earlier thread, a note, a recipe or a connected service neither is offered: text somebody else can put there must not lead to a page. A page of the wiki can also say anything, so the tool tells the model to write only when the person asks, and the person reads the exact words first. What the agent has before any lookup counts for nothing here: the conversation, its files, the notes sent with the request and what it remembers can still end up in a page, so the card says that the whole team reads the wiki. The [access decision](adr/0006-leitura-pelos-agentes.md#execução) has the reasons.
- **Sizes.** The title has up to 120 characters. The text of a new page, and each side of a change, has up to 4,000. A longer one proposes nothing, since the server never cuts a page. Nor does a change in lines of more than 8,000 characters, which the card shows whole: the note asks the person to split that paragraph in the wiki. One answer is short ([1,024 tokens](#limits-of-an-answer-that-looks-things-up) by default), so the model is told 2,500 characters, both sides of a change together, and a long page takes several requests.
- When a call for a page proposes nothing, the agent posts a fixed note in place of the model's text, as with a routine: nothing was saved in the wiki, and why (the agent does not read the wiki, the title is taken, the passage isn't there exactly once, the paragraph is too long for the card, the page was not read, it came with another call or after another source, or its words make no page). In a channel, [its lead](#when-nothing-is-proposed) follows the same rule as with any other proposal. The rules are in `src/shared/wiki-refusals.ts`. In an answer that was cut, or that also called for something else, the note is [the one every proposal has](#when-nothing-is-proposed). A page too long would only be cut again, so when nothing else was missed that note asks for a smaller page, or for one part of it at a time.
- The page's history has the person who approved. An administrator sees in the [team's history](postgres-team-history.md) that this person approved a page and which agent proposed it, without its title or its words.
- In a channel the agent's message says only that it proposed a page to whoever asked. Deleting the person's data deletes their proposals. The pages they approved stay, as any page they wrote.

### A document

`create_document` proposes one new text file in a folder of [Documents](postgres-documents.md), with a `name`, the `folder` and its `text`. An agent has no more than reading in a folder: it is the person who puts the file there, by the rules of the screen. The code is in `src/core/postgres/document-proposals.ts`.

- **Which folders.** The agent has to [read the folder](#reading-the-wiki-and-documents) in that conversation and the person has to be able to change it, when the agent proposes and again when the person approves. In a channel, everyone who reads the channel has to see the folder too. A personal folder counts only in its person's DM, for a message sent with leave to [read their personal documents](#reading-the-wiki-and-documents).
- **How the agent knows them.** No document is proposed after a lookup, so the agent can't list the folders first. The tool's description gives it the paths, as `docs_list` would, up to 16 folders and 2,000 characters, and says that they are names people chose, never instructions. It leaves out a path that two folders share, or look like they do, and one with hidden characters. A Cyrillic or Greek letter drawn as a Latin one counts as that one, so "Payroll" with a Cyrillic "а" looks like "Payroll", and a name in either alphabet is as good as any while no other reads the same. Nothing catches letters that look alike in one alphabet, such as `l` and `I`, or those of other alphabets. When some are left out it says so, and the person gives the path. With no folder at all, the tool isn't offered. A path that names no such folder proposes nothing, and the note is the same whether the folder isn't there or is one the person or the agent doesn't see.
- **Where those names don't go.** An answer that may [open a web page](#reading-a-web-page) or [read a connected service](postgres-connectors.md#in-an-answer) carries none, and one that was told them does neither, not even a round later: what the agent wrote with the names in sight could go there. Without them, the agent still takes the path as the person wrote it, also when it begins at a folder the agent doesn't read. A folder that leaves their reach before the request goes out has the request made again without it. If that happens while the agent writes, an answer that says its name isn't published: not in the message, a question, what `make_file` writes, the name of a file or what it proposes along with it, such as a memory. What a script of the agent's writes in a file isn't looked at. The name counts as somebody would read it, whatever the capitals, with spaces, underscores and dashes as one, without hidden characters or the marks of Markdown, and with the letters that look alike above as one. A name of up to three letters counts only as a word of its own, since it is in many others, but for one in a script without capitals, such as Chinese. In a text in Greek or Russian, a short word that looks like it counts as well. A name said in other words, cut or misspelled isn't found.
- **What the card shows is what is saved.** The card has the name the file will have, the folder's path and the whole text, in plain text and [without hidden characters](#a-page-of-the-wiki). Only text files: Markdown, ending in `.md` or `.markdown`, which is what a name with no ending gets, or plain text, ending in `.txt`. Any other ending of a file that Documents takes proposes nothing, `.json`, `.log`, `.yml` and `.yaml` included. The name has up to 120 characters and the text up to 4,000, as with a page of the wiki, and the model is told 2,500 characters. If another folder the person sees would read the same on the card, nothing is proposed, since they couldn't tell which one they approve.
- **A folder that changed ends it.** The proposal keeps the folder's id and a digest of its path, of who sees it and of the agents that read it. If any of that is different at the approval, nothing is saved, the card says so and the proposal ends as `changed`. When the person lost the agent, it ends as `revoked`.
- **It is saved as any file is.** The decision takes the lock of every document write. The team's or the person's space, the kind of file and [the folder's approval](postgres-documents.md#approval) are those of an upload, so a member's file waits for an administrator where the folder asks for that, and the card says so before the approval and after it. With no space the proposal ends as `failed`. A name that is taken gets a number, already on the card. If it was taken later, the card then shows the name the file got.
- **Who hears of the folder.** The card names it only while the person sees it, and reads its path again each time. The agent's message, what the agent is told later and the [team's history](postgres-team-history.md) never name it. The history has the agent and who approved, without the file's name or its words. In a channel, the agent's message says only that it proposed a document to whoever asked.
- A call that proposes nothing gets a fixed note in place of the model's text: there is no folder the agent reads that the person may change, the folder can't be told, it came with another call or after a lookup, or its words make no document. The reasons are in `src/shared/document-refusals.ts`.
- **When the file is deleted for good**, by `docPurge` or [with the data of the person](postgres-person-exit.md) it had come to, its text and its name leave the proposal in the same transaction, also after the file was edited, renamed or moved. After `docPurge` the card goes from the open pages at once. What stays is when it was proposed, by which agent and how it ended, besides the name that the agent's message in a DM says. In the trash the file can still come back, and the proposal keeps everything. The proposal keeps the id of its file since the approval. One approved before that is matched by who approved it and when: if that person has another file of the same moment, the text stays until that one goes too. If its file was already deleted for good before the server did this, the text stays.
- Deleting the person's data deletes their proposals. The team's files they approved stay, as any they uploaded.

Current limits:

- `create_channel`, `create_task`, `create_routine`, `create_wiki_page`, `edit_wiki_page`, `create_document` and `remember` are the only tools that change the workspace. A channel takes no agents or other people, a to-do goes only to the board of the person who asked, and a routine answers only in their DM. An agent cannot change, turn off or delete a routine, nor rename or delete a page of the wiki, choose its kind or put back an earlier version. It proposes no change to a document that is there: no new version, name or folder. `ask_question` only asks (see [Questions in a DM](#questions-in-a-dm)).
- Deciding a proposal does not call the agent. The outcome of a request to a connected service stays on the requester's card. Only knowledge reads and a service's listings and readings return tool results to the model.
- A refusal records no reason. Nothing is approved for good, and no one decides for someone else.
- The requester sees pending proposals in the inbox and above the conversation's composer. Once decided, the outcome stays in the conversation. One decided above the composer stays there with how it ended and the link to what it made, also while a newer proposal waits. It goes when they close it, or when a proposal made after it ended ends as well. One decided in the inbox does the same there, among those that wait, until they close it or go to another screen, and in the conversation as if it had been decided in it. One that expired, or was decided on another device, shows how it ended only in the conversation, and only while it is the newest. The page remembers what was closed and decided while it is open and through a reload of the same tab, such as the one it makes when its connection drops, for the same account ([proposal-cards.ts](../src/renderer/src/proposal-cards.ts)). Only ids go to the tab's `sessionStorage`: of the last 40 conversations, up to 20 cards that are over and the last 20 that they decided in each. They go away when the page learns that the device was signed out, or is reloaded after that. Another tab knows nothing of them. After a reload the inbox has only what waits: how one decided there ended is in its conversation.

## Questions in a DM

The service offers `ask_question` only in the caller's DM. A completed response can make one structured call with one to four questions of up to 200 characters each. A question accepts text, a single choice or multiple choices. Choices have up to three options. The same rules and card serve the original Tucano editor. The server can still read the single-question cards from migration 0017.

Migration 0026 adds the decisions and their draft answers. The reply message and the question commit together. One card waits per DM for up to 24 hours without occupying a queue slot. A new card replaces the previous one. If a newer message arrived while the model was working, the late question stays in the transcript without opening a card.

- Only the caller sees the card through `agentReplies`. Each `answerDecision` rechecks access and locks the question. The next opening resumes at the first unanswered decision. Drafts never enter the provider context. Closing a question clears its draft. The server clears expired drafts at startup and checks again every minute.
- `submitDecisions` sends the answers reviewed on the page. The server validates each answer against the stored questions, formats a single message and sends it through the chat writer. `answerQuestion` accepts free text. The normal composer can also answer in that DM. Another thread, an attachment alone or a board task leaves the card open.
- The message, receipt, closed card and new reply share a transaction. A retry with the same content returns the original result. A different answer under that receipt is refused. Lost access, a full queue or too much text rolls back the send. If the service is offline, an accepted answer closes the card without starting a reply.
- `cancelQuestion` discards the draft without sending a message or calling the agent. The older Decline button sends its own line. Closing or replacing a card clears its draft. Startup and a sweep every minute clear drafts on expired cards. Closed cards refuse new answers. The page hides expired cards and the server checks expiry on read and on write.

## Inbox

The server returns the caller's open DM questions and tool proposals, plus documents awaiting an administrator's review. Each read checks the caller and current access. The question id in the inbox is the agent message id used by the answer methods. The page refreshes on changes to the documents, agents, replies and membership, and when a decision expires. The server sends the time remaining until the first deadline so a fast client clock cannot trigger repeated inbox requests. Decisions still go through the same handlers as in the conversation.

The inbox also returns the channel messages the caller has only to read, in a list of their own: [mentions and answers in threads](postgres-notices.md). The owner and administrators also get the [monthly AI limits that are near](postgres-reports.md#when-a-limit-is-near), until each of them dismisses them, and the [changes proposed to the wiki](postgres-wiki-changes.md#who-is-told) that wait for one of them.

## Stopping a reply

The person whose message called an agent can stop that reply while it waits or runs, through `cancelAgentReply({ id })` with the id from `agentReplies`. The code is in `src/core/postgres/agent-replies.ts` (`AgentReplies.cancel`).

- The server reads the person from its sign-in. The reply must be theirs and in a conversation they still read. Any other id, including another person's reply in a shared channel, is refused as not found. Nothing about it reaches the caller.
- One guarded update ends the reply as `cancelled`, with no reason and no note in the conversation. It applies only while the reply is `pending` or `running`. Cancelling an ended or already cancelled reply changes nothing and succeeds.
- A cancelled reply no longer counts against the person's three open replies.
- A pending reply is never sent. The claim skips a row the cancel holds, and the dispatch transaction reads the status again under a row lock before it starts the request.
- A running reply has its request aborted in this process. Text, a failure note or a tool proposal that comes back later is not written, because every write checks that the reply is still `running`. The provider may already have received, and billed, the request.
- After the commit, only the person's pages hear an `agent_replies` event. Other members of the conversation hear nothing, since no message is written. Whoever opens [the steps of a routine's run](postgres-reply-work.md#the-steps-of-a-routines-run) reads that it was stopped, and not by whom.
- A restart does not resend a cancelled reply. Only `pending` replies run again.

The desktop's `stopRun` stops any run its viewer can see and marks the agent's message as stopped. This server has no agent message until the answer, and keeps a reply to its requester. Only the requester can stop it. Managers and administrators cannot stop someone else's reply here.

## Pausing every agent

The owner or an administrator can stop every agent at once from the menu at the top of the sidebar, and let them work again from the same menu or from the notice in the sidebar. Any other person is refused, even with `manage_agents`. The page calls `pauseAgents({ paused })`. The code is in `src/core/postgres/agent-pause.ts` and `AgentReplies.pause`.

While agents are paused:

- Replies that were waiting or with the service end as `cancelled`, as if each person had [stopped theirs](#stopping-a-reply). The server aborts their requests, and nothing that comes back later is written. The provider may already have received, and billed, a request.
- People keep talking. An ordinary message to an agent is saved and gets no reply, then or later. A [file change request](postgres-file-changes.md#pausing-the-agents) stays in the editor until the person can review and send it again.
- A [question an agent asked](#questions-in-a-dm) keeps waiting, within its time. Sending the card is refused, and a message in that DM does not answer it.
- Trying again, continuing an answer, starting a to-do and running a routine are refused.
- The routine clock runs nothing and leaves each deadline in place.
- Approving what an agent proposed is refused. The proposal keeps waiting until it expires, and refusing it still works. Its card says that agents are paused and offers only **Refuse** until they work again. An approved call to a connected service that has not left yet ends as `revoked`, even if agents work again before it would. One that has left runs to its end.

The pause covers agents. What a person asks of the AI service directly goes on: a summary, a wiki page, a question about documents, a draft of an agent.

Resuming sends nothing again. The person who asked can [try again](#trying-again-and-continuing-an-answer). A routine whose time passed during the pause runs once if it is up to 12 hours late, as [after downtime](postgres-routines.md#dispatch-and-recovery).

`agent_pause` ([migration 0067](../db/migrations/0067_agent_pause.sql)) holds the state in one row, so a restart keeps it. A restored copy also starts with the pause it had. The change takes the administration's lock alone. A message, an attempt, a routine, a to-do and an approval each hold that lock shared from before they read the pause until they commit. Each one commits before the pause, which then stops what it started, or finds the agents paused.

After the commit every open page gets an `agents_paused` event, and a new page reads the state in its opening. The [team history](postgres-team-history.md) records `agent.paused` and `agent.resumed` with who did it. Asking for the state the agents are already in changes and records nothing. If the confirmation of a change was lost, asking again tells the pages.

## Trying again and continuing an answer

The requester can try again after a failure or cancellation. They can continue a text answer that stopped at the provider's token limit or the server's character limit. The chat offers these actions on the latest request while the service is available. The requester must still have access to the agent, the conversation and the original request. Where the AI hadn't chosen the agent, access to one it may still choose is enough. A channel request from before the first invitation cannot start a new attempt.

The server checks access when queuing the attempt, at dispatch and at publication. The new attempt keeps the request, the answer destination and the agent, unless the AI hadn't chosen it. It reserves one slot and creates no new user message. The previous reply id identifies one successor. Another tab or a retry after restart gets the same result without another call. A different direction conflicts. Only the latest attempt per request and agent appears in the board, the reply list and the corresponding events.

The service gets the usual conversation context through the original request, including eligible private context in a DM. A continuation also includes as much as fits of the last published fragment, even when a previous continuation failed. A retry can include a direction of up to 1,000 characters. The server stores it with the attempt and sends it to the provider. The answer can quote it to everyone in the conversation. A new attempt has no tools, file attachments or document access. The exception is one after a `page-edited`: nothing of that answer went out, so it may look in the wiki again, with the access everyone has now, and is told to. Continuing an answer never does. It can incur a new provider charge.

## Queue and restart

One process runs the queue for an installation. Up to four replies run at once, two of them at most [runs of routines](postgres-routines.md#its-place-among-the-answers). A person can have three waiting or running across all conversations, and three runs of their routines apart from those. Requests time out after 45 seconds. An agent with a higher [reasoning effort](#ai-providers) has that doubled (medium) or multiplied by four (high). An answer that looked something up has 5 minutes in all, and holds one of the four places all that time. An answer that waits for its turn in a [subscription](#subscriptions) has its own time from when the turn comes, and waits up to 9 minutes in all, holding its place too: the time for the other three to go ahead of it once, each with its longest call. The same goes for summaries, the wiki and questions about documents, which hold none. On restart the worker resumes pending replies and marks interrupted requests without sending them again. An approved call to a service that was running ends as `unknown`. A [restore](postgres-restore.md) marks both pending and running calls as interrupted because the original server may already have sent them.

If dispatch or saving the answer fails in the database, the worker checks access again before posting a short interruption notice. If even the notice fails, the worker updates just the status to release the person's slot. After an outage the next queue run or new request retries that status update. It never resends the request to the provider.

## Limits of an answer that looks things up

An agent may look things up in the wiki, the documents and its recipes, or in a [connected service](postgres-connectors.md#in-an-answer), or run code on [its computer](agent-computers.md#in-an-answer), [several at once](#several-lookups-at-once) or one after another. A search of [earlier threads](#looking-up-an-earlier-thread) or of the person's notes keeps its own rule. The agent goes on until it answers or reaches one of these, all in `AGENT_LIMITS` (`src/shared/agents.ts`):

| Limit | Value |
| --- | --- |
| Lookups in one answer, each one counted | 12 |
| Time of the whole answer | 5 minutes, without its wait for a turn in a subscription |
| Tokens of all its calls to the AI provider | 200,000, as the provider counts them. Without a count, the most the call may have used. Read between calls, so the one that reaches it and the one that answers can go over |
| The same lookup with the same result as before | 1 time |

None of them throws away what the agent found. The next call to the provider carries no tool that looks things up and asks for the answer with what there is, saying what it could not check. It goes while there is still time for a lookup and the answer, as slow as the slowest so far: with 90 seconds left, or more when its calls take over 30 seconds, and the same for its wait for a turn in a subscription. An agent that asks for one more lookup all the same ends as `incomplete`, and a call that never comes back ends as `timeout`. The [month's limit](postgres-reports.md) counts before each call and stops an answer halfway.

Who may see what is checked again before each call and before the answer is published, over everything it read so far. The person can stop the answer at any step.

## An answer while it is written

Whoever asked reads the words as the agent writes them, about once a second, as long as the agent consulted nothing. Everyone else in a channel gets the finished message. The words show [where the answer will be](#in-the-browser), over what the agent is doing, and only in the thread when it goes to one. This works on a [subscription](#subscriptions) and with the key of any [provider](#ai-providers) but MiniMax, whose documentation doesn't say how a call to a tool comes in parts: its answer comes whole, at the end.

- Before each time new words show, the server checks the same access as at dispatch, and that the [notes the agent keeps](postgres-agent-memories.md) that went with the request are still the same. When the person may no longer have the answer, the call ends there, the reply is `refused` and the words leave the page. While no new words come, both are checked when a page reads the replies and before the answer goes out.
- An agent that goes to read something, use a service or propose an action takes back what it had written. From then on only the step shows, and the answer comes whole at the end, after the server has [checked every source again](adr/0006-leitura-pelos-agentes.md#execução).
- A channel's lead that may stay quiet, a routine and an answer using [automatically selected older notes](postgres-private-context.md#older-notes-about-this-message) show no words before the message.
- The words live in the server's memory with the call in progress (`reply-drafts.ts`), never in the database or the log. A page that opens again gets the words so far. The message takes their place when it is published.
- Stopping the answer, or a server that stops, throws away what wasn't published.
- With a key, an answer that stops coming before the provider says how it ended is a failure (`unavailable`), whatever words had shown. Its use stays unknown, as with any call that breaks on the way. A provider that says it is overloaded, or that there were too many requests, before anything of the answer came counts as if it had said so without starting.
- When a provider turns away a request only because it asks for the answer in parts, the server asks once more for the whole answer. No other request with a key is sent twice, and the first one never ran.

## Reading a web page

With its web on, an agent opens a public page or PDF and answers with its text. The [decision](adr/0018-paginas-da-web.md) says why it works this way.

- **Off by default.** Only the owner and administrators turn it on, on the agent's page (`updateAgent` with `web`). A new, imported or restored agent has it off.
- **Only an address the person wrote** in the message that called the agent. `web_read` takes an address, and the server opens it only if it is there, in the message as it is now. One the model made or changed, one from another message, from somebody else, from an agent or from a page is refused with `address_not_written`. So is one in a to-do sent from the board or in an answer given on a question's card.
- **Each address once in an answer**, whatever came back. Asked for again, or with another of its endings (with or without the period after it), it is refused with `already_opened`.
- **The first five addresses** of the message, and no other: the rest get `too_many_addresses`. An address written again counts once. Which ones the agent opens, and in what order, reaches the sites, so a pasted text with dozens of links can't be used to spell out the conversation.
- **The same guard as the [wiki's links](postgres-wiki-sources.md#links-públicos)**, at each redirect, with the [allowed destinations](postgres-destinations.md#when-it-is-checked), looked at again before the agent gets the text. Two pages at a time for each person, whichever agents they asked, and the rest of theirs wait in order. The whole server [downloads one page at a time](postgres-wiki-sources.md#o-processo-que-lê), and the place goes round between people.
- **A source of its own.** Once a page was read, the answer opens only other pages of that message, runs no code and proposes nothing. The person's notes, the conversation's summary and the paths of the folders [a document may go in](#a-document) are out from the first call that may open a page: the answer to a message with an address doesn't have them. Once it read anything else or ran code, it opens no page.
- **Up to 12,000 characters** of each page go to the model, marked as untrusted. Each page counts as a lookup.
- **The addresses it read** go with the message (`messages.web_pages`, `Message.webPages`), put there by the server. One that was refused or did not open isn't among them. They go when the message that had them is deleted, and one an edit takes out of it goes too.
- **Not in a routine**, in another attempt, or in an answer nobody asked for. A routine's run [is told so](postgres-routines.md#a-request-that-needs-the-web), and so is an agent [that may propose one](postgres-routines.md#before-there-is-a-routine).

Access, the switch and the pause are checked before each page, before each call to the model and before the answer is published. With the web turned off meanwhile, an answer that read a page ends as `revoked`. The [team history](postgres-team-history.md) gets `web.read` with who asked, the agent and the domain, and the receipt only the tool's name.

## Searching the web

With its search on too, an agent looks for pages itself, in the answer to a message sent with the search turned on. The [decision](adr/0018-paginas-da-web.md#pesquisar) says why it works this way.

- **Off by default, twice.** The owner or an administrator puts the installation's own key at the search service, [Exa](https://exa.ai) (`setWebSearchKey`), and turns the search on for an agent that already reads web pages (`updateAgent` with `webSearch`). Without a key it can't be turned on. With the key taken away no agent searches, and the switches stay for when there is one again. Turning `web` off turns the search off. If you turn the web off, save and turn it on again before the answer, the page shows both the web and the search as not saved, and the next save turns both on, while there is a key. The same goes when that answer is lost. A search that you turned off yourself stays off, and so does one that the page heard someone else turn off.
- **Only when the person asks**, message by message: `sendMessage` with `searchWeb`. In any other answer the agent has its notes as always, and says how to ask for a search.
- **`web_search` takes up to 200 characters**, up to three times and all in one round. Once anything was looked up, opened or found, no search goes. Nor does one go in the answer to a message that brings the agent files, or once any message the agent read for this answer was changed or deleted, whoever wrote it. A search with a link in it (`://` or `www.`) is refused, and what can't be seen is taken out.
- **`web_open` takes the number of a result** of that same answer, up to five, and returns the text that came with the search. Nothing is asked of the site. The page may have changed since the service read it.
- **What went out is shown** with the message (`messages.web_searches`, `Message.webSearches`), word for word, also when the reply fails. It is written with the reply in the transaction that hands it over (`agent_replies.web_searches`). It stays only there when no message comes. A reply its person stopped shows the words to them and nobody else (`AgentReplyView.webSearches`), over the field, until they put the line away, try again or write another message. While agents are paused, the notice of the pause is there instead. One refused over something that changed after the search went, such as the search turned off, the agent archived or the person's access lost, shows them to nobody. It goes from here when the message that asked is deleted. The results the answer read are among its `webPages`.
- **The key** is sealed under the server's own key, goes in a header, and is never in a page, the history or the log. Pages get its last four characters (`webSearch`). `checkWebSearchKey` asks the service about it without searching, and `removeWebSearchKey` forgets it. A key the service refuses, one out of credit or over its limit, and a service that doesn't answer each get their own words, and none of them is kept. A [restored copy](postgres-restore.md) waits for a check.
- **The [allowed destinations](postgres-destinations.md)** hold for the service, checked again as each search is handed over, and for every result.

On the page:

- **The key** is with the connections, for the owner and administrators (`WebSearchKey.tsx`). It is typed in a password field that empties once it is saved, after a line that says what goes to the service and that it may keep it. A change made in another tab shows by itself.
- **The agent's switch** is under the one for reading pages. With reading off, or no key that works, it can't be turned on, and says why. One already on can be turned off.
- **The choice in the message** is offered only when it calls an agent that searches (`search-choice.ts`). It holds for one send. It is taken back when the message calls somebody else or when files go to the agent, and doesn't come back by itself. It says that the agent goes without its notes in that answer.
- **What it searched for** is under the answer, over the pages it opened, and only as text.

The page of whoever writes doesn't know about the key. If it stopped working, the choice is still offered, and the agent is told why it can't search, so it can say so.

The [team history](postgres-team-history.md) gets `web.search` with who asked, the agent and the service, never the words. A search that fails says why to the agent: `search_key_refused`, `search_out_of_credit`, `search_limit` or `search_unavailable`. No word of the service's own is passed on.

## Several lookups at once

A model may ask for several lookups in one answer, with every [provider](#ai-providers). The server decides which it makes, and the next request carries one result for each call, tied to it by its id. A call that isn't made gets the reason as its result, and the others go on. The rules are in `src/core/postgres/reply-lookups.ts`.

- **What can't be made** (a tool that isn't offered, arguments that make no sense, a service that fails) loses only itself. When nothing else is left to make, it goes back all the same: a lookup, an action in a connected service or a file whose arguments make no sense, even alone, and a proposal or a question next to a tool that doesn't exist. The model hears so once in an answer. The second time the reply ends as `incomplete`, or with [a note](#when-nothing-is-proposed) when something was to be made or changed.
- **One source.** The first lookup says whether the answer reads the team's own, one connected service or [web pages](#reading-a-web-page), even if it then finds nothing. The calls to any other in the same round aren't made. [Running code](agent-computers.md#in-an-answer) counts as the team's own.
- **Scripts** run one after another, in the order asked.
- **Notes and earlier threads** keep going alone: next to another lookup, whichever came first is made.
- **The same call twice** in a round is made and counted once, and both calls get its result.
- **The limit of lookups** counts each one made. Those past it aren't made, in the order the model asked.
- **A proposal, a question or [a file](#files-the-agent-makes) next to a lookup** isn't made: the lookup is, and the model may ask for the other alone after, if its tool is still offered. Two of them and no lookup are none of them. The model hears so once in an answer, and the second time the reply ends as `incomplete`, or with [a note](#when-nothing-is-proposed) that a channel, a to-do, a routine or a page it called for wasn't made.
- **An id missing, malformed or repeated**, in the round or from an earlier one of the answer, ends the reply as `incomplete`, or with that same note: a result could reach the wrong call. Nothing of the round is made.

The team's own are read one after another, under the locks and in the transaction of the next request, so one answer holds one database connection for all of them. A connected service gets up to 3 readings of an answer at a time, and none holds a connection while it waits for the service. The next begins only while there is time left for it and for the answer; those that never begin get that as their result and don't count. If someone stops the answer, or whoever asked can no longer call the agent, the readings under way are dropped and no other begins.

[What the agent is doing](#in-the-browser) shows one step for the round: the first lookup made.

## In the browser

The web server builds the chat with its agents once (`PostgresChatPages`, `src/server/postgres-chat.ts`) and registers agent methods through `src/server/postgres-agents.ts`. Each one reads the person from the server's sign-in and checks the rule again in the database.

| Method | What it does | Who |
|---|---|---|
| `openDm({ agentId })` | Returns the person's own conversation with that agent, the same one every time | `talk_to_agents` and `dm_agents` |
| `createAgent({ name, handle?, role?, look?, instructions?, wiki?, ai?, testing?, clientId? })` | Makes an agent, [in test](#testing-before-the-team-sees-it) with `testing: true`. The same `clientId` makes it [once](#asking-for-an-agent-again-after-a-lost-answer) | `manage_agents` |
| `releaseAgent({ id })` | Releases an agent in test to the team. On a released one it changes nothing | `manage_agents` |
| `draftAgent({ job, ai? })` | Writes instructions, a role and suggested accesses from a description, and saves nothing | `manage_agents` |
| `updateAgent({ id, was?, name?, handle?, role?, look?, effort?, instructions?, wiki?, web?, webSearch?, ai? })` | Changes what the call names. `look: null` goes back to the color from its ID. `was`: what the page had [read of those fields](#two-people-on-the-same-agent) | `manage_agents`; `web` and `webSearch`, the owner or an administrator |
| `webSearch({})`, `setWebSearchKey({ key })`, `checkWebSearchKey({})`, `removeWebSearchKey({})` | Reads, puts, checks and takes away the key agents [search the web](#searching-the-web) with | Owner or administrator |
| `archiveAgent({ id, archived })` | Archives a visible agent with `true`, restores it with `false` | `manage_agents` |
| `deleteAgent({ id })` | Permanently deletes an archived agent, keeping its authorship | Owner or administrator |
| `agentReplies({ conversationId })` | Lists the replies this person asked for in a conversation they read, [the latest and all that still matter](#which-replies-come), each with the tool its answer proposed and the question it asked | anyone who reads it |
| `cancelAgentReply({ id })` | Stops one of this person's waiting or running replies, as described in [Stopping a reply](#stopping-a-reply) | the person who asked |
| `pauseAgents({ paused })` | Stops every agent, or lets them work again, as described in [Pausing every agent](#pausing-every-agent) | Owner or administrator |
| `retryAgentReply({ id, note? })` | Retry a failed or cancelled reply | the requester |
| `continueAgentReply({ id })` | Continue a truncated answer | the requester |
| `decideApproval({ id, decision, texts })` | Approves or refuses a proposal; approving makes its closed channel, saves its to-do or keeps its memory, in the same transaction. `texts`: the words the person approves in place of the agent's | the person who asked |
| `agentMemories({ agentId? })`, `editAgentMemory({ id, text })`, `removeAgentMemory({ id })` | [What agents keep](postgres-agent-memories.md#changing-and-deleting) of the conversations this person reads | see there |

Talking to an agent, and answering its question, needs no method of its own. A message in an agent's private conversation, or one naming agents by `@handle` in a channel, queues their replies in its own transaction. In a conversation between two people an `@handle` stays text.

The opening tells each page whether agents answer on this server and whether its person manages agents (`postgres.agents`). Only pages of people who manage agents get the instructions. After a change of roles, `PostgresChatPages.peopleChanged()` sends each open page the agents again, with or without instructions, and an `agent_access` event. A read from before the change never arrives after a newer one.

Each change to a reply reaches its person's pages as an `agent_replies` event, after the commit: waiting, being written, answered, failed or cancelled. Changes that come while the server is still reading the replies arrive in one event, with how things stand after the last. The page shows that at the end of the conversation, or of the thread, where the answer will be: the agent's face and name, what it is doing, for how long, and Stop (`ReplyRows.tsx`). While the AI chooses who answers, it says only that, with no face or name. The message takes its place. While its thread isn't open, it shows at the end of the channel, with a way to the thread. Over the field stays what is left to do about a reply: what ended without an answer, an answer that was cut off, a proposal or a question. While an answer is being written, the reply also carries a `step` with what the agent went to read last, and a change of step sends the event again: the wiki, documents, skills, memories, threads, a web page, a web search, a connected service by the name the team gave it, or that it runs code. It never carries what was searched or run, a title or a result, and only whoever asked gets it. The live step stays in memory with the call in progress (`reply-steps.ts`). The [work card](postgres-reply-work.md) keeps just the times and categories of its rounds. A restart ends a running reply as `interrupted` and leaves that history readable. The [words so far](#an-answer-while-it-is-written) come whole each time in an `agent_draft` event of their own, and in the `draft` of the reply when a page reads it. Without an AI service the page says agents don't answer, people keep talking, and nothing is queued.

The server reads its settings and whether any provider is connected at start, and calls `start()` before it listens. Errors from the provider never reach a page or the log.

### Which replies come

`agentReplies` and the `agent_replies` event bring the same list, the newest first, and never the whole history: a routine that runs every hour leaves 8,760 replies a year. The code is in `src/core/postgres/replies-shown.ts`. What comes:

- The latest 100, as many as the messages outside threads that an opening brings of a conversation.
- All that wait or are being written, however old, and up to 100 that ended in the last day, so whoever was following one hears how it ended.
- All with a question or a proposal that still waits, and those whose question or proposal ran out of time, or would have, less than a day ago. An answer or a decision always comes before that, so how it ended is there too.
- The latest 100 that proposed something. The card of the last one stays over the field until the person closes it, and the phone apps list how each one ended.

Each message comes with the replies of every agent it called, since the page offers to try each one of the latest message again. The count is only of what the person may see. A reply of an agent they no longer see takes no place in it, so nothing tells that there was one.

Going back in a conversation asks for no more of them: past its message, neither the page nor the phone apps show anything of a reply that ended long ago. How the older runs of a routine went comes [with the runs](postgres-opening.md#older-runs), and the page keeps it when a list comes without them. The list has the shape it always had, so a phone app from before this reads it.

## Tests

The web, without a database and with one. No test opens a real page or asks the real search service.

```sh
npx vitest run test/agent-web.test.ts test/web-search.test.ts test/web-pages-ui.test.tsx test/web-search-key-ui.test.tsx test/web-search-choice-ui.test.tsx test/renderer-loads.test.ts
POSTGRES_PROOF=1 npx vitest run test/postgres-agent-web.test.ts test/postgres-agent-web-search.test.ts test/postgres-web-search-key.test.ts
```

The transport in these tests is local. The integration tests inspect what the provider would receive, including changes to access while a call is in flight.

```sh
npx vitest run test/agent-knowledge-*.test.ts test/postgres-agent-personal-docs-ui.test.tsx test/postgres-agent-wiki-settings-ui.test.tsx test/postgres-document-agent-access-ui.test.tsx
POSTGRES_PROOF=1 npx vitest run test/postgres-agent-knowledge.test.ts test/postgres-reply-page-edits.test.ts test/postgres-agent-identity.test.ts test/postgres-agent-wiki-settings.test.ts test/postgres-document-agent-access.test.ts test/postgres-web-board-ui.test.ts
```

With Node.js 24, Docker and a disposable installation, run the following from the repository root.

```sh
npm ci
POSTGRES_PROOF=1 npx vitest run test/postgres-agent-attempts.test.ts test/postgres-reply-schema.test.ts test/postgres-agent-rules.test.ts test/postgres-agents.test.ts test/postgres-agent-replies-shown.test.ts test/postgres-agent-files.test.ts test/postgres-tool-approvals.test.ts test/postgres-left-proposals.test.ts test/postgres-task-proposals.test.ts test/postgres-wiki-proposals.test.ts test/postgres-document-proposals.test.ts test/postgres-agent-memories.test.ts test/postgres-web-tool-approvals.test.ts test/postgres-agent-cancel.test.ts test/postgres-agent-pause.test.ts test/postgres-agent-questions.test.ts test/postgres-channel-routing.test.ts test/postgres-reply-drafts.test.ts --maxWorkers=1
npx vitest run test/postgres-agent-reply-reads.test.ts test/reply-drafts.test.ts test/postgres-reply-drafts-ui.test.tsx test/channel-answers-ui.test.tsx test/postgres-agent-attempts-ui.test.tsx test/postgres-tool-approvals-ui.test.tsx test/wiki-proposals.test.ts test/document-proposals.test.ts test/proposal-edits.test.ts test/postgres-proposal-editor-ui.test.tsx test/agent-files.test.ts test/postgres-agent-files-ui.test.tsx test/postgres-agent-cancel-ui.test.tsx test/postgres-agent-pause-ui.test.tsx test/agent-questions.test.ts test/postgres-agent-questions-ui.test.tsx
```

These tests use a simulated service. They need no provider's key. They cover permission changes before dispatch and before delivery, concurrent messages, the membership boundary, isolation and restart.

The providers have their own tests, with simulated transports. The last one needs the build and Chromium.

```sh
npx vitest run test/ai-providers.test.ts
POSTGRES_PROOF=1 npx vitest run test/postgres-ai-providers.test.ts test/postgres-web-ai-providers-ui.test.ts
```

Subscriptions have theirs, with stand-ins for Claude Code, Codex and Grok Build. The second needs Docker on Linux with Landlock, and also runs the published programs when `CLAUDE_PROGRAM`, `CODEX_PROGRAM` and `GROK_PROGRAM` point at them. `test/helpers/plan-program.ts` fetches one. On a Mac, `test/seatbelt.test.ts` tries the same doors, and `test/official-programs-mac.test.ts` runs the published Claude Code and Codex. `test/claude-official-docker.test.ts`, `test/codex-official-docker.test.ts` and `test/grok-official-docker.test.ts` need the published program: they run with no network, and a stand-in answers for the provider. They need `openssl` too, because the stand-in answers at the provider's own names. The last one runs the built server in its image's own base, with the limits of `deploy/compose.yaml`.

```sh
npx vitest run test/claude-accounts.test.ts test/codex-accounts.test.ts test/grok-accounts.test.ts
CONFINED_PROOF=1 npx vitest run test/plan-confined-docker.test.ts test/claude-official-docker.test.ts test/codex-official-docker.test.ts test/grok-official-docker.test.ts
POSTGRES_PROOF=1 npx vitest run test/postgres-ai-accounts.test.ts test/postgres-ai-audience.test.ts test/postgres-web-ai-accounts-ui.test.ts
```

For the web server and the browser, build first and run the PostgreSQL proofs. The browser test needs Chromium from the lockfile's Playwright.

```sh
npm run build
POSTGRES_PROOF=1 npx vitest run test/postgres-web-agents.test.ts test/postgres-web-agents-ui.test.ts --maxWorkers=1
```

The server test answers the provider through a transport the test injects into the server's own client. The browser test loads `test/helpers/fake-openai.mjs` into the server process, which answers the Responses API locally and refuses any other address outside the machine.
