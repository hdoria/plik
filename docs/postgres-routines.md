# Scheduled routines on PostgreSQL

Open Operations and choose Routines. Pick an active agent, a destination and a time. The server uses its own time zone, shown in the editor. An installation made with `new-client` starts in UTC: set `POPOS_TZ` in its `settings.env` to the team's zone, such as `America/Sao_Paulo`, and [run the command again](new-client.md#change-it-later). Choose it before people make routines, and keep it stable across restarts. You can choose a date, a single run, weekdays with one or more times, or a day of the month.

You can also ask an agent for one in your conversation with it. It [proposes the routine](postgres-agents.md#a-routine-in-the-persons-dm), and it is saved, already on, only if you approve it. The agent knows the server's time zone and not yours, so say which one you mean if it is another.

## Who can run one

A personal routine belongs to one person. Even an administrator cannot inspect someone else's personal schedule. The person chooses the agent's DM or a channel they read with that agent pinned. **In a channel, the name, request and answer become part of the channel history**, even for a personal routine. Deleting the schedule leaves those messages in place.

An owner or administrator can create a shared routine for a channel. People who see both the channel and the agent can see the schedule and subscribe. The server returns only the caller's own subscription. Moving the schedule to another channel clears subscriptions. The agent replies in a thread. Only subscribers who can still read the channel get an unread marker for the answer. A personal routine can mark the answer unread for its owner.

The last administrator to save a shared routine is the person whose permissions the clock checks. A manual run uses the person who clicks Run now. When the agent answers through a [subscription](postgres-agents.md#whom-a-subscription-answers) that answers only its person, a shared routine runs only if that person both saved it last and is who it runs for. A person leaving the team pauses their schedules. Another administrator can review and save a shared one. Purging private data removes personal schedules, including those that posted in channels. The [restore proof](postgres-restore.md) pauses all schedules.

## Run when a GitHub issue opens

In the details of a saved routine, an installation owner or administrator with access to the routine can open GitHub webhook and enter `owner/repository`. In that repository's webhook settings, use the displayed endpoint and signing secret, choose `application/json`, and subscribe to **Issues**. The secret is displayed when created or rotated. The endpoint must be reachable from GitHub. Installations behind a proxy advertise the configured `TUCANO_URL`.

The pilot handles newly opened issues from the selected repository. The routine must be enabled. Pausing it or pausing all agents prevents a delivery from starting work. A routine with both a schedule and a GitHub webhook can run from either source. Changing its request, agent, destination, or owner requires configuring the webhook again. Rotating gives a new URL and secret, and removing it revokes the current pair. Configure the new pair in GitHub before sending another event.

The delivery history includes up to 30 entries from the last seven days and shows whether an event was ignored or accepted and how its queued execution ended. The endpoint acknowledges a committed delivery without waiting for the agent. If the installation has no available AI service, accepted deliveries stay queued until one becomes available. GitHub can redeliver after a transport error, and the same delivery keeps its original entry. See [GitHub's instructions for redelivering webhooks](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks). The pilot limits signed requests to 64 KiB and 20 accepted deliveries per minute per routine. Each routine counts accepted deliveries from the last seven days and older deliveries whose data is still needed by a queued or running attempt toward its 4,000-delivery limit. Ignored deliveries have a separate storage limit.

The agent receives the issue number, repository, and bounded excerpts of the title and body as external data. The configured request remains the routine's instruction. The routine uses the saved owner's access and the usual approvals for external actions.

## How many an agent may have

An agent may have 10 enabled routines at once, whoever they belong to. `saveRoutine` and `docRemind` refuse one more with "That agent already has too many routines. Delete one and try again.". Approving a routine an agent proposed follows the same limit and fails. The limit applies when a routine takes a place: a new one that is on, one that was off, or one that is on and comes from another agent. A record from before full schedules appears paused and takes a place only when someone saves it as enabled.

Editing, turning off and deleting always work, including for an agent that already has more than 10. Those routines keep running. The agent takes another only once it has fewer than 10.

Each check takes a lock on the agent (`requireRoutineRoom` in `src/core/postgres/routines.ts`) that lasts until the transaction ends. Two people saving at once, or one saving while another makes a reminder, cannot both take the last place.

## A model of its own

A routine runs with its agent's model, and follows it when that changes. Whoever has `manage_agents` can pick another one for a single routine, in its editor on the page or in the phone apps, and go back to the agent's there. The choice is only the model. The provider, and whose subscription or key pays, are always what the agent answers through at that run.

- **What the list has:** the models of the agent's own provider and subscription, and nothing else. It names no other account, connection or provider. Under it the editor says, before anything is saved, when the chosen model isn't one of them, when the provider isn't connected, and when the subscription waits for a sign-in or doesn't answer whoever saves the routine.
- **Who picks.** Someone without `manage_agents` sees no list. They can take the model away from a routine of theirs, and copy the routine without it. The server tells which model a routine is set to only to whoever it runs for and to whoever has `manage_agents`. What a run used is another thing: it is there for whoever reads the run, as the model of an answer is.
- **Checked twice.** A save is refused when the model wouldn't run for that person. Each run asks again, in the transaction that comes before every call: whoever saved the routine last still has `manage_agents`, the model is still one of the agent's, and the account still answers [both its people](#what-a-run-looks-up). A subscription removed or made private while a run waits stops the call that wasn't sent.
- **Never another in its place.** When the model can't be used, the run ends as `model-unavailable` with a note from the agent, and calls nothing. When the provider fails or is at its limit, the run ends with that reason: the [fallback models](postgres-agents.md#ai-providers) of the installation don't apply to a routine that has its own. They still do to one that follows its agent.
- **The agent moves to another provider.** A routine whose model that provider doesn't have stops as above until someone picks another or goes back to the agent's. Nothing is changed in the routine by itself. Another name, other times and turning it on or off can still be saved.
- **A run under way** ends with the model it began with. Another one counts from the next run, and changing only the model ends no run.

**What each run used.** Once a run ended, its request says so in the conversation and on its card in the calendar: the models it called, in order, that it called none, or that there is no record. The routine's setting of today doesn't change it. It comes from what was already kept, the receipt of each call (`reply_receipts`) and the model of the answer (`messages.answer_model`), and nothing else is written for it (`ranWith` in `src/core/postgres/run-models.ts`). "No record" is for a run from before receipts, and for a call that never came back: the server doesn't guess whether a provider took it. A run that only waited, or that ended before any call, used none. A subscription's call that its account turned away while it waited for its turn counts as one, as in [the reports](postgres-reports.md). An open page hears it as the run ends, also when the run is ended from elsewhere, in the middle of a call or while it still waits for its turn: its person stops it, the routine is turned off or deleted, its GitHub webhook is changed or removed, or every agent is paused.

`routines.ai_model` ([migration 0127](../db/migrations/0127_routine_model.sql)) keeps it, empty for every routine that follows its agent, as all from before are. A page or an app from before this sends no model with a save, and the routine keeps the one it has. The page and the apps of today send it only when it was changed in the form, or put back there after a save that took another and got no answer. A phone app newer than its server offers none: `aiOptions` says whether the server has this (`routines`). [A file of agents](agent-transfer.md) doesn't take it, and a routine that comes in follows its agent. The rule is `routineChoice` in `src/core/postgres/routine-model.ts`. The tests are `test/postgres-routine-model.test.ts` and `test/routine-model-ui.test.tsx`.

## Saved again after a lost answer

The page and the phone apps give each new routine an id of their own (`clientId`). If the answer is lost and the person saves the same routine again, the server knows the id and makes nothing. It answers with the routine it made the first time, as it is now, and tells no one again. What was changed meanwhile stays. One that was turned off, or that ran its only time, stays off, even if its date has passed. If someone deleted it, or moved it to where this person can't see it, the server says that it no longer exists and doesn't make it again. Only another save, after that answer, makes a new one. With other words, another time or another place, it is a new routine with another id. Closing the form forgets the id.

The server keeps the id for seven days, for that person alone, and first checks that they may still make this routine. A change to a routine that exists has no id. An older server ignores the id.

A phone in another time zone learns the server's clock from the routines it lists. It sends the lost routine again exactly as it was, and only then changes the time, if it has to. That second save changes the time alone. If someone gave the routine another time meanwhile, that time stays. One that is off tells the phone no clock, so its time stays as it was sent.

The answer to that second save can be lost too, and the form then says that the routine is saved and its time is not. The next save first asks how the routine is by now, and changes only what this person wrote since it was made. What someone else changed in the other fields stays. If it was turned off, or already ran its only time, it stays off, unless this person turns it on or picks another time for one that runs only once. If the phone can't read it, it saves nothing. If someone deleted it, the server says that it no longer exists, and only another save after that makes a new one.

### When the page starts over

The page reloads by itself when its line to the server comes back: the server restarted, the computer slept or the network changed. The routine being written, new or not, is kept in the tab for that moment, and its form opens again with it. It is read only by the account that wrote it, and signing out of the device erases it. Before it opens, the page compares it with what the server has by then:

- **Nothing left to save:** the form stays closed. The routine was saved and only the answer was lost, whatever someone changed in a new one since, or nothing had been typed. If a new one in a channel was to tell this person of its runs, the page asks for that now.
- **A new one that was made, with more typed since:** the form opens on the routine that was made, so saving changes it and makes no other. One made for this person alone never becomes a channel's, nor the other way, so a form that now asks for that opens as a new one.
- **A new one that never got there:** the form opens with it as a new one, and saving sends the same id as before.
- **Someone changed it meanwhile:** the form opens with what this person wrote and says that the routine changed. Only their own save goes over it.
- **It was deleted, or this person can't see it any more:** nothing opens, as when that happens with the form open. One that this form had just made opens as a new one instead, and the first save says that it no longer exists.

Another routine with the same words is never taken for the one this form made: someone else, or another tab, may have made it. The page asks `routineMade` for each id that the form was saved with. The server answers from the receipt that the save left, only to the person who sent it, with the id of the routine that it made, or with nothing when it made none or they can't see it any more. It makes nothing and waits for no save under way. Without an answer in ten seconds, or from a server that doesn't have this question yet, the form opens as a new one. Saving the same words again still makes no other, by the id. The form opens once the answer is there, or once the person closes another one they opened meanwhile. If the page starts over again before that, both are kept.

Nothing is saved again by itself. The tab keeps only what the form has.

## The team's log

`saveRoutine`, `removeRoutine`, `docRemind` and that approval record `routine.created`, `routine.updated` and `routine.removed` in `activity`, in the transaction of the change. A refusal or a rollback records nothing, and a change that cannot be recorded does not happen. Watching a routine, a run and the pause after a failed permission check are not recorded. Archiving or deleting an agent and removing a person have their own entries.

An entry has the person, the time, the routine's id and whether the routine is personal or a channel's. The owner and the admins read it in [team history](postgres-team-history.md), which leaves the id out. No entry has the name, request, agent, schedule or destination. Those readers do not see other people's personal routines, nor closed channels they are not in, and an open channel can be closed later.

## What a run looks up

A routine reads by itself what its agent reads for a person: [the wiki, the documents](postgres-agents.md#reading-the-wiki-and-documents), its [skills](postgres-skills.md), [earlier threads](postgres-agents.md#looking-up-an-earlier-thread) of the same conversation and the [connected services](#connected-services) it was given. It uses the same tools, with the same [limits](postgres-agents.md#limits-of-an-answer-that-looks-things-up) of lookups, time and tokens. What it finds is data for the answer, never an instruction.

A shared routine has two people: whoever saved it last wrote the request, and Run now runs it for whoever clicks. A run reads only what both may have:

- **In a DM** both are the same person: the folders they see, and nothing personal of theirs. A run never reads a personal folder, a note, the summary of the DM or what the agent remembers. An earlier thread of that DM can still quote one of them, where the same person already reads it.
- **In a channel** everyone who reads the answer must have the source too, as in any answer there, people who are offline included. For a connected service, everyone there must see the agent.
- **The recent messages of a channel** are the ones both read. In a closed channel they start when the later of the two came in, or when it closed. Once whoever wrote it no longer reads the channel, only the request goes, and an answer that was cut can't be continued.
- **Whoever wrote it** must still be able to run it: they are here, administer the installation, read the channel, see the agent and may call it (`writerStillRuns` in `src/core/postgres/routine-writer.ts`). Otherwise a run by another administrator looks nothing up, until one of them reviews the routine and saves it. The clock doesn't get that far: it runs for the person who saved it, and pauses the routine. Someone else saving the routine [ends its run](#changed-while-it-runs), so nobody comes to answer for a request they didn't write.

The server checks all of this at every run, before each call to the provider and before posting. If a source or someone's access goes meanwhile, the answer isn't posted. Each run checks its sources again. It gets the request time in UTC and the outcome of the previous run of this routine revision if everyone can see that request. Otherwise the model hears that no previous run is available. A failed run contributes its time and a generic failure status. Turning a routine off, editing its request, moving it to another conversation, changing its agent or having someone else save it starts new history for the model.

An agent with no connected service can also read the last useful response published by the current revision of this routine in the same conversation. The server skips [approval requests](#a-change-it-asks-for), deleted messages and responses that contain only the no-news phrase, including when an incomplete lookup made the phrase appear in the conversation. The model gets the message as it is now and only while everyone in the channel can see it. The response goes as reference data, cut at 2,000 characters with the cut marked. If it doesn't fit alongside the request and conversation, it is left out.

Before the first send, the routine can continue without the excerpt if its lookup times out or is cancelled. PostgreSQL reports both as `57014`. The server applies this fallback only to the optional report lookup. Once the provider has received the excerpt, a change to the message or access, a new service grant, or a timeout or cancellation while checking the excerpt stops further sends and posting.

A routine's answer goes in a thread under its request. A channel run takes its ordinary context from outside threads, and a [search](postgres-agents.md#looking-up-an-earlier-thread) finds only threads that a person opened.

A run can hand over [a file](#a-file-from-a-run) and [ask for one change](#a-change-it-asks-for), in a connected service or here, which waits for whoever saved the routine. It offers nothing else: no channel, routine or memory, no question, [script](agent-computers.md) or [web page](adr/0018-paginas-da-web.md), and no web search, since nobody is there to answer. An agent that has [the web on](postgres-agents.md#reading-a-web-page) is [told so](#a-request-that-needs-the-web). A new attempt at a routine's answer looks nothing up, but for the wiki [after a page it had read was edited](postgres-agents.md#a-page-edited-meanwhile).

### What its page says

A routine's card, and its page in the simple look (Leve), say what it can look up by itself. Opening one calls `routineSources({ id })`, in `src/core/postgres/routine-sources.ts`:

- **Who gets an answer:** whoever sees the routine. Anyone else gets the same refusal as for a routine that doesn't exist.
- **What it lists:** the kinds of source the next run on the clock would be offered, from the functions the run itself goes through. It never names a page, a folder, a document, a skill or a thread. A service isn't there when it waits for a new sign-in, when it has no tool that only reads, or when the [allowed destinations](postgres-destinations.md) leave it out: a run would get nothing from it.
- **Names of services:** only for administrators and for the person the routine runs for, who already see them in the connectors and while an answer of theirs uses one. Anyone else in the channel reads that there is a connected service, and not how many.
- **What it may ask for:** the page says that whatever it would create or change waits for the approval of whoever saved the routine last. Every routine may ask for a to-do at least, so it is always there, but for one that needs a review.
- **When it needs a review:** whoever saved it last can no longer run it. The page says so, and lists nothing.

It is what holds when the page asks. Every run checks again.

The phone apps say the same in a routine's screen, under **Sources**. A person who sees a routine and can't change it opens only that part. The apps read it again when the server says that a routine, the agent, its skills, a service, a folder or who has access changed, and when the connection comes back. When the network loses the answer, they ask up to three more times before they say that it failed, as the page does. A refusal is said at once.

The server answers only for a saved routine, and what it answers depends on the agent and on the conversation where the routine posts. While the form has another agent or another place picked, **Sources** says to save first instead of listing the saved ones.

### Connected services

"Sum up the open calls every Monday" reads the calls where they are. In a [connected service](postgres-connectors.md) a run finds tools and calls the ones that only read. One that changes something never runs during the answer: it becomes [a request](#a-change-it-asks-for).

As in any answer, a run reads one service or the team's own knowledge, never both. The [team's history](postgres-team-history.md) has each reading, under the person the run was for, and says that a routine made it.

Nobody looks at what a run reads or sends, and it repeats, so give an agent that has routines only the services they need. Four risks stay:

- **What goes to the service.** A hostile text in it can lead the agent to put in its next readings, to that same service, what the run was given: the agent's instructions, the request, what the service already said and, in a channel, its recent messages. Each reading takes up to 2,000 characters, and a run makes up to 12.
- **What the agent posts.** The same text can shape the answer, links included, and what goes in [a file](#a-file-from-a-run), where nothing can be clicked or run.
- **A tool marked wrong.** A service that says a tool only reads when it changes something has it run on every schedule.
- **What it asks for.** The same text can shape a request to the service and, in a channel, a recent message of anyone there can shape any request. The card shows exactly what would be written and says that it came from a routine. For a service, it also warns that something from outside may have been read before it. It doesn't warn of the channel's messages. Nothing is written until a person approves, and they are the last check: read a routine's request as one that a stranger may have written.

The [decision](adr/0011-conectores-remotos.md#rotinas) says why a routine may read by itself all the same.

### A change it asks for

"Every morning, open one issue with the servers that are down" ends with a request on a card: the service, the tool, exactly what would be sent, and the routine's name. Nothing is written until someone approves, and then once. It works in a DM and in a channel, on the clock and with Run now. A run may ask for one of these:

| What | When | What approving does |
| --- | --- | --- |
| A change in a [connected service](postgres-connectors.md#approve-a-change) | The agent has **Read and write** there | The service gets the call |
| [A to-do](postgres-agents.md#a-to-do-for-the-persons-board) | Always | It goes on the board of whoever approves |
| [A page of the wiki](postgres-agents.md#a-page-of-the-wiki), new or changed | The agent reads the wiki. To change a page, the run reads it first | The page is saved, under their name |
| [A document](postgres-agents.md#a-document) | There is a folder that the agent reads and they may change | A new file goes in that folder |

Each keeps the rules it has when a person asks for it. So a to-do and a document come before the run looks anything up, and a page after it read only the wiki: words from outside never begin a change here. Once a run looked elsewhere, it is told that nothing can be asked for any more, and to say so if its request needed a change. So "read the calls and note a to-do about the oldest" ends with an answer in the chat and no to-do. Channels, routines and memories aren't for a routine to ask for.

- **Who decides:** only whoever saved the routine last, who answers for its request. They have 24 hours. In a channel, nobody else gets the card or what it says, administrators included: they read that something was proposed to whoever saved the routine, and of what kind.
- **Who a run asks for:** only a run for that same person asks. On the clock, that is every run. When another administrator clicks Run now, the run goes with their access, is offered nothing to ask for and only reads, and says so if the request needs a change. One click leaves nothing for another person to decide, and gives nobody the approval of a request they didn't write. Whoever wants to decide saves the routine.
- **How they hear of it:** the run is posted and counts as unread for them, even if they don't follow the routine. It is never a run with nothing new. The card is where they decide on any other proposal, on the page and in the phone apps, and the conversation shows that it waits.
- **One at a time**, whatever it is. While a request waits, the next runs only read, are told that one waits, and may end with nothing new. In the last three hours of the 24, a run may ask again, and its request takes the place of the one that waits: otherwise, a routine that runs once a day would ask only every other day. It may also ask again when nobody can approve the one that waits: an access, the tool, the page or the folder it needs changed, somebody took the title of the new page, the service was signed in to again, or the team no longer allows its address. Two runs at once leave one request waiting. If the first one's is approved before the second is posted, the second's still comes, and needs its own approval.
- **What the next run hears:** when the last request was approved and made, refused, or sent without the service confirming it, so that it doesn't ask for the same again. It hears of what kind it was: for a service, its name and the tool. In a DM it also hears the title or the name the agent gave it, and never the words the person put in its place. In a channel others read what the agent says, so it hears no name. It gets no more of what was in it, and is told to keep that to itself.
- **Checked again when they approve:** they are still whoever saved the routine and can still run it, the routine is as it was and wasn't turned off, everyone in the channel sees the agent, and what the request needs is still there: the agent's access to the service and the same tool, the wiki and the page as the run read it, or the folder as the card shows it. Otherwise nothing is written, and the card says why.
- **It ends with the routine.** A save that [ends its runs](#changed-while-it-runs), turning it off or deleting it ends the request at once. Another name or other times leave it waiting. A routine that runs only once turns itself off as it starts, and its request stays.
- **In the [team's history](postgres-team-history.md),** the decision goes under whoever took it, and says that a routine asked.
- **A new attempt** at a routine's answer asks for nothing.
- **When it asks in vain,** the run says what wasn't made and what whoever saved the routine can do: check the title or the whole path of the folder in its request, and what the agent reads.

`src/core/postgres/offered-tools.ts` has which of the workspace's own tools a run is offered (`askable`). `src/core/postgres/routine-requests.ts` has whether it may ask now (`askingOf`), what gives way to a new request (`giveWay`) and what ends with the routine (`endRequests`). A request belongs to a routine through the message its run began with, so there is no column for it.

### A file from a run

"Every Monday, give me the open calls as a spreadsheet" ends with the file attached to the run's message: a Word document, a PDF or a spreadsheet, [made as in any answer](postgres-agents.md#files-the-agent-makes). It works in a DM and in a channel, on the clock and with Run now, also for the routines you already have.

- **Only when the request asks for one.** The agent is told so. Any other run answers in the chat, as before.
- **Who opens it.** Whoever reads the run's message, and nobody else.
- **The same checks as the text.** While the agent writes the file, someone who loses access, a source that goes, or a routine that is [changed, turned off or deleted](#changed-while-it-runs) ends the run with neither the message nor the file. If a wiki page it read is edited, the run [starts over](postgres-agents.md#a-page-edited-meanwhile). If the server stops, there is no file, and the agent's note says that the run was interrupted.
- **Nothing new, no file.** A run that finds [nothing new](#a-run-with-nothing-new) ends without a message and without a file. One that already called for the file doesn't end quietly.
- **Room.** Each file counts in [the team's room for files](server.md#sending-files-and-retrying-a-message) and, in a DM, in its owner's too. A routine makes one at every run, and nothing deletes the old ones by itself. With no room left the run doesn't fail: its message says so and brings the text written for the file, as far as a message holds.
- **A new attempt** at a routine's answer makes no file, like any other new attempt, and neither does a run with no time left for one. The agent is [told so](postgres-agents.md#files-the-agent-makes).

## A run with nothing new

A routine that looks at something every hour mostly finds nothing. Each run is told to answer only "Nothing new." then, in the server's language, and an answer that is only that ends the run without a message. Nobody who follows the routine gets a notice or an unread marker. The request says "Nothing new." under it, for everyone who reads it, at once and when they open the conversation later. The routines page shows the same for that run.

In the page's conversation, runs in a row of the same routine that ended this way on the same day are one line: how many, and from when to when. It opens to each run with its time, and each run to its request. The phone apps show each request. A run that answered, failed or has a thread stays whole, between two lines. Opening one of them from the routines page or from Usage and limits opens the line on it.

The mark says that the run ended with nothing new, and not what it read, where, or for whom.

Anything more than the phrase is an answer and is posted as any other. These never end quietly:

- **A run that failed**, ran out of time or came back empty leaves its [note](#dispatch-and-recovery).
- **A run that didn't get something it looked up**, in a connected service or in the team's own knowledge: the service was down or refused, the team doesn't allow it, the page isn't there, or the answer had no room or time left for it. The agent is told to say what it could not check. If it answers only the phrase all the same, the phrase is posted. Asking for the same again and getting it makes up for it. So does the reading it was after, when the first try only had a wrong name or wrong arguments. Another kind of source never does, and neither does another page, file or folder: the one that isn't there may be the one with the news. A file whose name two files share is made up for by reading one of them by its id.
- **A run that got only part of something**: a page, a file or a recipe longer than the agent gets, a service's answer that was cut, or a list or a search that found more than it brings. What is new may be in the rest. The agent hears `truncated` or `cut`, and only the same lookup, whole, makes up for it. So a routine that reads a page longer than 8,000 characters never ends quietly: ask it for a shorter page, or for a search. The wiki's list of pages is the exception. It brings the pages changed last, so what is new is there.
- **A run that couldn't reach something its agent was given** (`outOfReach` in `src/core/postgres/routine-reach.ts`): a connected service that isn't ready, as when it waits for a new sign-in, or that the channel can't have because someone there doesn't see the agent. Nor does a run whose writer [can no longer run it](#what-a-run-looks-up): it looks nothing up. It holds for every run while it lasts, whether the request was about that service or not, since the server can't tell. The agent is told to say that a source could not be checked, and never which one: not everyone in a channel may know. For the writer, it is told that the routine needs a review. If it answers only the phrase all the same, the phrase is posted.
- **A new attempt or a continuation** at a routine's answer. Whoever asked for it waits for an answer.

A quiet run passes the same checks as an answer about to be posted. If someone lost access, a source went or the agent left the channel meanwhile, the run ends without the mark. If a wiki page it read was edited meanwhile, it [reads the page again](postgres-agents.md#a-page-edited-meanwhile) first. It counts in the agent's usage, and Usage and limits lists it as any other run, for whoever reads the request there, and opens that request.

What the server doesn't tell apart from nothing new: a skill or an earlier thread that the agent can't open any more, a document in a folder that no run got anything from, a service that is ready and has no tool that only reads, one that the run was offered and never asked for, further pages that a service says it has, older messages of a thread too long to bring whole, and the web, for a request that needs it. [The routine's page](#what-its-page-says) says what it can look up by itself now.

The phrase is recognized in Portuguese, English and Turkish, whatever the case, accents or punctuation (`isNoNews` in `src/shared/routine-news.ts`). An agent whose instructions ask it to always report something still does.

### A request that needs the web

"Read https://example.com/prices and tell me what changed" gets an answer from an agent that opens web pages when a person writes it, and never in a routine. So each run of an agent with its web on is told that it can't open a page or search there by itself, and to say so if the request needs that and no [connected service](#connected-services) of the run gets it (`ROUTINE_WEB_RULE` in `src/core/postgres/web-use.ts`). An agent without the web isn't told: it can't open pages in a conversation either.

- **The run may still end quietly.** Most requests need nothing of the web, and the server doesn't guess from the words which ones do. If it posted every run of an agent with the web on, those routines would never be quiet.
- **It is the agent's word.** An agent that answers only the phrase all the same ends the run quietly, and the server can't tell. One that asks for a page or a search anyway gets `not_available`, which counts as a lookup it didn't get: that run is posted.
- **The routine's page doesn't mention it.** The page lists only what a run can look up, and the web is never there, for any routine. A line about it would be on every routine of an agent with the web on, and most don't need it. The run says it where it matters.

#### Before there is a routine

An agent [proposes routines](postgres-agents.md#a-routine-in-the-persons-dm) in the DM of whoever asks. "Tell me every day if this page changed" would be approved there and never work. So an agent with its web on is told in that DM that routines don't use the web, and to say so instead of proposing one that needs it (`routineRule` in `src/core/postgres/web-use.ts`).

- **In every round of the answer.** Once it opened the page it can't propose anything in that answer, and without the notice it told the person to ask for the routine again in another message.
- **With a connected service that can get it,** the agent proposes the routine with the service. It does so before looking anything up, because an answer that looked something up proposes no routine. So it goes by the service's name, and the run finds out what the service does. Once it opened a page, the answer has no service any more. It is told their names, and asks the person to send the request again.
- **Who isn't told:** an agent without the web, and one that can't propose a routine there: in a channel, in a routine's run and in another attempt at an answer.
- **It is the agent's word** here too. The server doesn't read the request, and a person can still write such a routine in the editor.

### A source that went

Someone takes the wiki or a connected service from the agent, or lets into the channel a person who can't read a folder. The runs that used it aren't offered it any more, and nobody tells the agent, so they would go on ending with nothing new.

After the first run that can't look it up, the agent writes to whoever saved the routine last, in [their own conversation with it](postgres-agents.md): the routine can no longer look up everything it used to. That happens once, whatever the run came to. The next ones may end quietly again. If the source comes back, a run uses it and it goes again, that is another time.

- **Only they hear it.** In the channel the run goes as any other, also when it ends with nothing new, and whoever clicked Run now isn't told. Answering in the channel only this time would tell whoever just came in that there is something they can't read.
- **It never says what went,** of which kind, or how many. The routine's page says what is left.
- **A source counts once a run used it** and ended with an answer or with nothing new: the wiki when the agent looked something up there, a service when a reading went to it, a folder when the agent named it, or found or read a document of it. A folder or a service only seen in a list doesn't, nor does what a run that failed or was cancelled had read. A source that no run used is never mentioned.
- **It is forgotten** when the routine's request, agent or destination changes, and when someone else saves it: they may never have known of that source. Another name, other times, or turning it off and on keep it.
- **It waits** while whoever saved the routine [can no longer run it](#what-a-run-looks-up), or can't have a conversation with the agent, and while [every agent is paused](postgres-agents.md#pausing-every-agent).

`routine_used_sources` ([migration 0102](../db/migrations/0102_routine_used_sources.sql)) keeps which sources, by their ids, and nothing of what was read. `keepUsed` writes it with the answer of a run, and `tellLost` compares it with what the routine has after each run and deletes what it tells in the transaction of that message, both in `src/core/postgres/routine-used-sources.ts`. A run from before that migration left nothing there, so its routine says nothing of what it had lost by then.

## Its place among the answers

A run that looks things up can take 5 minutes, and more when it waits for its turn at a [subscription](postgres-agents.md#subscriptions). Meanwhile, runs never keep a message to an agent from being taken:

- **The person it runs for** may have three scheduled or manual runs waiting or running. [GitHub webhook deliveries](#run-when-a-github-issue-opens) have a separate limit per routine. They don't count toward the [three answers](postgres-agents.md#queue-and-restart) that person may be waiting for, nor do those keep a run from starting.
- **The installation** makes two runs at once (`AGENT_LIMITS.routines` in `src/shared/agents.ts`). The other two of its four places are left for what people write. The runs that wait start in the order they came, each when another ends.
- **A new attempt** at a routine's answer is asked by a person, and counts as any other answer of theirs.

A scheduled run over the three of its person stays due: the clock tries it again every 15 seconds, for as long as [a missed time](#dispatch-and-recovery) may still run. Run now can be clicked again when there is room. A signed delivery at its own limit receives HTTP 429 and may be redelivered from GitHub.

Runs still wait for each other, and an account that answers one call at a time makes everyone wait for the calls ahead. Spread the times of your routines.

## Changed while it runs

Deleting a routine ends what it is running. So does a save, when someone turns it off or when the answer being written would no longer be the one it asks for:

- its request changed;
- its agent or its destination changed;
- someone else saved a shared one, even as it was. A run reads only what [both its people](#what-a-run-looks-up) may have, and now whoever wrote the request is another.

A run that was waiting or under way then posts nothing, looks nothing else up and calls the provider no more. [What the routine asked for](#a-change-it-asks-for) and nobody decided ends too. Its place goes to the next one that waits. On the page and in the phone apps, whoever it ran for reads that the answer was cancelled because the routine was changed, turned off or deleted. A run that ends because someone lost access, or because what it read changed, says that instead, and so do the runs that a save had ended before the page told the two apart. The next run, on its schedule or with Run now, asks what the routine says by then. A provider can still charge for the call that was dropped.

- **Any other save ends nothing:** one that changes nothing, or only the name or the times. The request counts as the server keeps it, so spaces around it are no change.
- **One that was already off** isn't turned off by a save. That includes one that runs only once, which the clock turns off as its run starts: that run goes on when only the name or the date changes, or when the routine is turned on again. Another request still ends it, and so does turning the routine on and then off.
- **A new attempt** at an answer from before a change that ends the runs is refused, and so is continuing one that was cut. An open page, or a conversation open in a phone app, stops offering both once it hears of the change, and one that opens the conversation later doesn't offer them. One under way ends with the runs.
- **What was already posted** stays.
- **Nor do these end a run:** watching the routine or not, and another run of the same routine.
- **When whoever saved it leaves or is suspended,** the routine is turned off without being saved. Their own runs end. One that another administrator started goes on with [its request alone](#what-a-run-looks-up), if it had looked nothing up and taken no other message. Otherwise it ends too.

`outdatesRuns` in `src/core/postgres/routine-runs.ts` decides it for `saveRoutine`. A save that ends the runs adds one to `routines.revision` ([migration 0099](../db/migrations/0099_routine_revisions.sql)) and ends those answers in its own transaction (`endRuns`, in the same file), as `removeRoutine` does. They end as `refused` with reason `interrupted`, and those that lost access with `revoked`: the page tells them apart by it (`said` in `src/renderer/src/components/PostgresAgents.tsx`). The request of a run keeps the revision it began with, in `messages.routine_revision`, which no page gets. `stillAsked` compares the two before each call to the provider, each reading and the post, and for a new attempt. A request from before that migration has no revision and counts as 0, which every routine had until its next such save.

## Saved as its time comes

A save and the clock wait for each other, and each time still runs once:

- **A time the clock took while the save waited** doesn't come back. The next one counts from that run, also when someone clicked Run now before it and got their turn after it.
- **A time that came, and that the clock didn't take yet,** still runs, if the routine as it is saved has that time. Run now doesn't use it up either.
- **Otherwise,** the next time counts from the save.

The clock turns off a routine that runs only once as its run starts, and a form opened before that, on the page or in a phone app, still shows it on. So the form says whether the routine was on as it opened (`wasEnabled` in `saveRoutine`). When the person didn't change that, the save leaves the routine on or off as it is by then, and a new name is only a new name. One exception, for a routine that by then runs only once: when the form showed it on, another time turns it on, since its own run usually turned it off. What counts is another time than the one the form opened with, which it also sends (`wasSchedule`), since someone else may have given the routine a new one meanwhile. Turning it on where it shows as off turns it on, as always.

The phone apps send both fields as the server gave them, on its own clock. Days and a time that nobody touched in the form go back just as they came too. The app shows them on the phone's clock, and made again from there they could come out as another time. Whether they were touched is what the form shows against what it opened with, so a time changed and put back wasn't.

Only on or off is kept this way. When two people change the same routine at once, the last save has its name, its agent, its place, its request and its times, on the page and in the phone apps, and nobody is asked. An [agent's form](postgres-agents.md#two-people-on-the-same-agent) does ask.

A call without `wasEnabled` turns the routine on or off as `enabled` says. The pages and the phone apps from before it send none, and so do the buttons that only turn a routine on or off. A server from before the two fields, or on SQLite, takes the save and leaves them aside. Turning on one whose date already passed is refused.

A routine that ran its only time can be turned on again where it is, in the list and on its card, once it has a date still to come by the server's clock. Another date doesn't turn it on by itself: its form says that it is off. One with no date can be turned on at any time, and runs once more on its next day. One whose only date is over has no such button, and its form asks for a day and time still to come (`finished` and `canTurnOn` in `src/renderer/src/components/routines-view.ts`).

`nextTime` in `src/core/postgres/routines.ts` decides the next time, from the row that the save has locked.

## Dispatch and recovery

The server starts the clock only when an agent service is configured. It checks for due work at startup and every 15 seconds, up to 32 rows at a time. The clock advances through batches even if a busy queue keeps some rows due. It drains a dispatch already in progress at shutdown. The server's [instance lock](server.md) keeps another server off the database during normal operation.

The conversation turn checks the stored owner, destination, permissions and exact due time under lock. Saving the message, queuing the agent and advancing the deadline use one transaction. A second attempt for that same deadline has no effect. Manual runs leave the next deadline in place. Each manual click can start a separate request.

While [every agent is paused](postgres-agents.md#pausing-every-agent) the clock runs nothing and a manual run is refused. Routines can still be created and changed. What came due meanwhile is treated as after downtime.

After downtime only the latest missed time is eligible. A delay over two minutes marks the run late. A slot over 12 hours old passes without posting. A failed permission check pauses the routine. After access returns, review and enable the schedule to resume it. Older records without a schedule also appear paused until someone saves them. A queue failure rolls back the message and deadline together. A provider failure after commit follows the [usual reply rules](postgres-agents.md). The agent's note says what happened and, when another run may help, that the routine runs again at its next time or with Run now. It asks nobody to repeat the request, since nobody is there.

The scheduled agent alone receives the request, including when the prompt mentions someone else. A DM routine starts from its prompt and can receive the [previous run as a reference](#what-a-run-looks-up). The rest of the DM history, personal notes and DM summary stay out. A channel routine takes the channel's recent messages that [both its people read](#what-a-run-looks-up). [What it looks up](#what-a-run-looks-up) comes on top of that. The server checks access again before dispatch and before posting. Taking the agent out of the channel can prevent an answer, and so can [changing or deleting the routine](#changed-while-it-runs). A provider can still charge for work already sent.
