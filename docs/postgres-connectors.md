# Connectors on PostgreSQL

The owner and administrators connect outside services, and decide what each agent may do with each one. The server talks to a service over remote [MCP](https://modelcontextprotocol.io) (streamable HTTP). The [decision](adr/0011-conectores-remotos.md) explains the choices.

The screen is **People and roles**, under **Connectors**. What one agent may do with each of them is also set on [its own page](postgres-agents.md#its-channels-skills-and-connectors). The code is in `src/core/remote-mcp/` (network, sign-in and one conversation with a service), `src/core/postgres/connectors.ts` and `src/server/postgres-connectors.ts`. The catalog is `src/shared/connector-catalog.ts`, the same one the local app uses, without the services that need a program on someone's computer. Migration `0056_connectors.sql` creates the tables.

## Connect a service

Pick it in the catalog, or give its MCP address. There are three ways to sign in:

| Way | What happens |
| --- | --- |
| The service's page (OAuth) | The server registers itself with the service, and **Connect** opens the service's page in the browser. A browser that blocks the new tab leaves a link to it in the window. The phone apps do the same with the phone's browser. After signing in, the person comes back to `<TUCANO_URL>/connectors/callback` |
| A token | It is pasted once, and sent to that service only |
| None | For a service open to whoever reaches it |

For a service of the catalog, the window first says what agents can do there, with one line for reading and one for changes. The phone apps say the same. It isn't there when a service is connected again or by its address. The texts are in `src/shared/connector-abilities.ts`, written from each service's own documentation. The tools the service gives after connecting are what counts.

Some services register no app on their own: Google, Slack and Figma. The window shows how to create the company's app there, with the return address to paste.

A service is kept only after it answers with its tools. A wrong token, an address that isn't an MCP server and a service that doesn't answer within 20 seconds each get their own message. Nothing is kept for someone who stops being an administrator, or is [suspended](postgres-suspension.md), before the service answers.

What the agents do there is done as the account that signed in, for everyone here. Use an account that has only what they need.

Whoever signs people in for a service must identify itself by the address it was found at. One that names someone else is refused before anything is sent to it. The company's own app is kept for connecting again, and asked for again when the service starts signing people in elsewhere.

A sign-in at the service's page works once, for the person who started it, within 10 minutes. If the same link arrives again in the 10 minutes after it ends well, that person hears that the service is connected, and nothing is done twice. It ends where that person is signed in to this server. The desktop app opens the link in the system's browser, which may not be: the page it comes back to then has **Open in the app**, and [the app finishes the sign-in](desktop-client.md#connecting-a-service). The phone apps work the same way, with the phone's browser: **Connect** opens the page as soon as the server gives its address, and only if it is on https and the person is still on that screen. The screen that waits has a button to open the page again, and says so if the phone couldn't open a browser. The browser never goes back to the app by itself. Tap **Open in the app** if the page shows it, or go back to the app when the page says that the service is connected. For such a link a phone app opens another server than the one on the screen only when a sign-in was started on that phone, for that server, in the last 10 minutes. A server in a folder of an address has no such button, because the app reaches none. Nor has the page in a browser signed in as someone else: sign out there first, or start in that browser. When the service refuses, the page says so and that sign-in ends: go back to the app and start again. The phone apps hear of it at once, for up to 10 minutes after, and offer to start again. Only the person who started that sign-in is told.

### Asking again after a lost answer

`connectService` takes a `clientId`, the id that the page gives each request, with up to 100 visible characters. The same request sent again with the same id connects nothing more, also when both arrive together. It answers with the connector that the first one made. The receipt stays in `made_receipts` for 7 days ([made-once.ts](../src/core/postgres/made-once.ts)). It is written with the connector, so a request that failed leaves none.

- The server checks first that the person still manages connectors, with the refusal of any other request. Then comes the receipt, and only then the allowed destinations, the limit of connectors and the name. Whoever lost that access hears nothing of what was connected.
- The service isn't asked again. While the first request is still with the service, the same one waits for it. If the first ends in a refusal, the second tries by itself. When several wait for it, any of them may try next, and no more than one is ever connected.
- The key is part of the request, like the service, its address, its name and the way to sign in. The same id with any of these changed is refused. The page sends a corrected key as another request, so the service is always asked about it.
- A connector renamed meanwhile keeps its new name. One connected again with another key keeps that key: the older request doesn't put its own back.
- One that was removed isn't connected again. The refusal has the code `not-found`, and what the page sends next is another request.
- Pages read the list again after each answer, also the repeated one, which may be the first that this page gets.
- Without a `clientId`, each request connects a service, as before.

A sign-in at the service's page uses no id. Asking for the page again only starts another sign-in, and [the link back works once](#connect-a-service). `reconnectService` needs none either: it changes the connector that it names, and the same key sent again leaves it the same.

The page sends the same id while what is typed is the same and the first request wasn't confirmed, also from the window closed and opened again. It knows the request by a digest, not by the key. It forgets the id when it is reloaded and when the person signs out. The phone apps send no id: after a lost answer they read the list again.

## What a connector shows

| State | Meaning |
| --- | --- |
| Connected | Agents with access can use it |
| Blocked | It is connected, and the [allowed destinations](postgres-destinations.md) leave out its domain. No agent uses it until the list includes it |
| Renewal blocked | They leave out only the domain that renews its sign-in. Agents use it until the sign-in has to be renewed |
| Waiting for a check | The installation was restored from a backup. Check it, then give the agents their access again |
| Connect again | The service refuses the sign-in, or this server can't read it since `server.key` changed. If a service added by address starts asking for a sign-in, edit the connection |

**Check** asks the service for its tools again. **Connect again** replaces the token or the sign-in, keeps the agents' access and ends the requests waiting for approval. **Remove** erases what signs in to it, its tools and every agent's access. Nothing changes at the service itself, so revoke the token there too.

Limits are in `CONNECTION_LIMITS` ([connections.ts](../src/shared/connections.ts)) and `TOOL_LIMITS` ([session.ts](../src/core/remote-mcp/session.ts)). A tool that is malformed or too large is left out, and the connector says how many were.

### Edit a service added by address

The owner and administrators can choose **Edit address and sign-in** on the web, desktop, Android and iPhone. Leave the address blank to keep it. The screen shows the current origin, since the saved path or query may contain a secret. To keep the agents' access at a new origin, confirm the displayed destination before testing. The origin includes the scheme, host and port. Changing the path alone requires no confirmation.

![Editing a connector and confirming its new origin](images/pt/connector-edit-origin.png)

Choose no sign-in, a token or the service's sign-in page. You can leave the token blank when keeping the existing token at the same origin. Another origin requires a new token or another sign-in method. An OAuth edit begins a fresh sign-in. If the service requires an application to be registered in advance, enter its credentials again.

The server keeps the previous configuration until the new destination passes the same network and allowed-destinations checks and lists its tools. It saves the new configuration, keeps the connector's identity and current agent access, and ends requests waiting for approval in one transaction. It checks that the administrator and the device that started the edit still have access. The team history records the administrator and connector name. Where an edit's answer was lost, the app checks the receipt before reporting whether it can confirm the change. The receipt holds no address or credential. A late edit cannot overwrite a configuration another administrator already saved.

Reconnecting checks the configuration shown when the form opened before sending a token or starting OAuth. After a connector has been edited, a client that cannot include that configuration's revision must update before it can reconnect. An agent's lookup also stays with the configuration it was offered in its round. A later edit can end its reply before it sends a tool call or uses the result.

## What an agent may do

Access is per agent and connector: none (the default), read, or read and write. Only the owner and administrators set it. `manage_agents` is not enough.

A tool counts as reading when the service declares `readOnlyHint` and nothing against it, or when the catalog knows it only reads. Everything else counts as writing. A name never makes a tool a reading one, but it can take that back: `delete_issue`, `run_query` and `http_request` count as writing whatever the service declares. So does a name that every JavaScript object has, such as `constructor`.

## In an answer

An agent with access gets three tools, the same for every service and every [AI provider](postgres-agents.md#ai-providers):

| Tool | What it does |
| --- | --- |
| `service_tools` | Lists the service's tools, or finds them by name or by words. When nothing matches, it says so and lists them all |
| `service_read` | Calls a tool that only reads, while the agent answers |
| `service_propose` | Leaves a request to call a tool that changes something. Nothing runs yet |

The code is in `src/shared/agent-service-tools.ts` and `src/core/postgres/connector-use.ts`. Limits are in `SERVICE_LIMITS`: 2,000 characters of arguments in a reading, 8,000 in a request, and 8,000 characters of each result for the model. Each reading has 20 seconds, within [the limits of the whole answer](postgres-agents.md#limits-of-an-answer-that-looks-things-up), and an answer can have [up to 3 at a time](postgres-agents.md#several-lookups-at-once). A request to change something always goes alone. One the service can't take proposes nothing, and what the person reads then is in [When nothing is proposed](postgres-agents.md#when-nothing-is-proposed).

A whole number too large to arrive as written is refused, and the model is told to send it as text. A tool whose arguments don't fit the limit is listed without them, and says so.

An answer has one source. Once it read a service it reads nothing else: no other service, no wiki, documents, notes or earlier threads. Nor does it run code. Once it read something of the team's, or [ran code on its computer](agent-computers.md#in-an-answer), it reads no service. This keeps a hostile text in one place from sending private data to another. A round that carries the person's notes or the conversation's summary doesn't offer `service_read`. Looking a tool up reads only this server's database, and takes both out of the rounds that follow. What the model wrote or reasoned before that stays with it. The paths of the folders [a document may go in](postgres-agents.md#a-document) don't go in any round of an answer that has a service, and one that was told them reads none. The arguments of a reading can still carry words from the conversation, or from files sent with the message, to that one service.

In a channel, services are available only while everyone who reads it sees the agent. A [routine](postgres-routines.md#connected-services) reads them by itself, and [a change it asks for](postgres-routines.md#a-change-it-asks-for) waits for whoever saved it last. New attempts at an answer don't use them.

### Approve a change

The card shows the service, the tool and the exact arguments. A character that would hide shows as its code, except one picture selector right after an emoji. Only the person who asked sees it and decides, within 24 hours. "Always allow" is refused. In a channel, the agent's note says neither the service nor the tool.

What is written in a file, a document, a web page or a connected service can shape what the agent asks for, as with [code that ran on a file](agent-computers.md#in-an-answer). So the card says that one may have been read before. It says so when this answer was [sent a picture, a PDF or the text of a document](postgres-agents.md#files-sent-to-an-agent), listed, searched or read [Documents](postgres-agents.md#reading-the-wiki-and-documents), or read a service, the same one included. It also says so when another of the same conversation was sent one or asked for any of these, or asked to [open a page](postgres-agents.md#reading-a-web-page), searched the web or had [the internet on its computer](agent-computers.md#ask-for-the-internet). This holds however long ago it was, and even if the message was deleted since. An answer that opened a page asks for no change itself. After code and any of these, the card has one sentence for both. Once decided, the card still says it, as what happened and with nothing left to check. It never gives the name of the file, the document or the service, or the address. It says nothing of a file the agent wasn't sent, or that only went to its computer and no script read. Once that message is deleted, the server can't tell which kinds of file it had, and the card gives the notice. Nor does it say anything of the team's wiki or recipes ([why](adr/0011-conectores-remotos.md#o-que-conta-como-leitura-no-aviso)), of looking up which tools a service has, or of what came from another conversation. A request made before the server kept this has no notice.

They can [edit the texts in the arguments](postgres-agents.md#change-the-words-before-approving) first. The service, the tool, its account and the other values stay. An address or a channel is a text too, so the card shows the edited arguments before they can be approved. An agent's instructions, such as whom it may write to, do not bind what its person writes there. Only the agent's access to the connector limits it.

Approving sends the call once, as shown. The server first asks the service for its tools again and checks the person, the conversation, the agent and its access. The last check happens once the connection is open, right before the call is handed to it. After access is taken away, no call is handed over; one from just before may still be on its way.

| Outcome | Meaning |
| --- | --- |
| `done` | The service confirmed |
| `failed` | The service said it did not take it, the tool answered with an error, or it was never sent |
| `revoked` | Someone lost access before it was sent. Taking the agent's access away and giving it back also ends what it asked before |
| `changed` | The tool is gone, or its description, arguments or class changed. It was not sent |
| `reconnected` | The service's configuration or sign-in changed after the request was made. It was not sent, and what was waiting ends at once. Renewing a token by itself ends nothing |
| `blocked` | Its service isn't one of the [allowed destinations](postgres-destinations.md). It was not sent |
| `unknown` | It was sent, and nothing says whether it happened: a timeout, a lost connection, an error inside the service, or a server that stopped. Look at the service before asking again |

An approved call has 45 seconds and is never sent a second time. The card never shows the service's own words.

### A form or a diagram in the answer

Some services send a form or a diagram along with a tool ([MCP Apps](https://github.com/modelcontextprotocol/ext-apps)). In **Manage**, under **Cards in the conversation**, the owner or an administrator allows them for one connector, after seeing the origin they come from. Nobody has them until then, and the service isn't told that they can open. Where they aren't allowed, and in the phone apps, the answer is text, as before.

Once allowed, an answer that read a tool with one has a card under it, for whoever asked and nobody else. It is closed. **Open** asks the service for the page and reads the tool again, with the same arguments. The answer's text stays above, whatever happens in the card. An answer in a routine's run has no card.

The page is the service's own program, so it runs isolated. It has no origin and no storage, and it can't load or send anything with a web request. It can't open a window, leave for another address or see anything of the app around it. All it can ask for is one of that service's tools, by a message, within limits in `SCREEN_LIMITS` (`src/shared/connector-screen.ts`):

| It asks for | What happens |
| --- | --- |
| A tool that only reads | The server calls it, and the page gets the result |
| A tool that changes something | A request waits over the message field, as in [Approve a change](#approve-a-change). The page hears how it ended |
| A tool the service keeps for agents, or any other thing | It is refused |

A card has one request at a time, and none after one with an unknown outcome. The request says that the card asked for it, not the agent. When the same card already asked for the same change, and it was approved and made, the request says so: approving it may make the change again. It is the same when the tool and the arguments are, as the card sent them or as the person changed them before approving. It says so too while they change the text of the new one, which may end up as the one that was made.

A change that a page asks for can be done, refused or unknown. When the answer doesn't come, in 45 seconds or because the connection dropped, the app reads the reply's request again, for up to 10 seconds. If the one it sent is there, the page waits for its decision as usual. If it isn't, or those readings don't come either, the card and the page say that nobody could confirm it, never that it failed. A reading that wasn't answered changed nothing: the page hears that, and may read again.

After a change that wasn't made, or one that nobody could confirm, the page can't ask for anything until the person clicks in it or presses Enter or Space there again. **Approve** starts to work one second after the request comes up, which makes it unlikely that a click meant for the page lands on it. If the page takes the keyboard while someone writes in the conversation, the keyboard goes back to them. A letter or two may reach the page before that, so the third time in a row that nobody touched the page, the card closes and says why. A click, a tap or Tab takes it into the page, and Escape brings it back to the card.

The server checks the person, the conversation, the agent, its access and the connector before each of these, as the request leaves and before the page gets anything. The card closes for good when any of them changed since the answer. So it does when an administrator stops allowing cards, or when the connector is signed in to again or gets another origin.

A page doesn't open when it isn't `text/html;profile=mcp-app`, weighs more than 1 MB or says that it needs another address. The card says why, and the text stays.

Some limits remain. What someone types in a card can reach the service, and the card says so. Browsers don't stop a page from using WebRTC inside a frame it creates itself. That way it could reach another computer, tell the service the network address of that person's computer and send out what is in the card. A browser may also open a connection to an address that a page names, without sending a request (`preconnect`), and the address itself can carry a few words. With two cards open, the page of one can take the keyboard from the other. The service says which of its tools only read, for its page as for an agent. In the phone apps, a request that came from a card doesn't say so. It does say that the same change was already made, and an app from before that leaves the decision on such a request to the browser or the desktop app. Allow cards only from a service you trust with that.

## The server's network

A service must have a public `https` address. The server checks every address its name resolves to, connects to the one it checked, and refuses loopback, private ranges, Docker's networks and cloud metadata. A redirect stays on the same origin. An answer can weigh 4 MB.

To let agents use a server inside the company's network, the operator lists its origin in the server's environment and restarts it:

```bash
TUCANO_CONNECTOR_INTERNAL_ORIGINS=https://mcp.example.internal:8443,http://10.0.0.7:3000
```

The [allowed destinations](postgres-destinations.md) are another check, on the names agents may ask for. A server listed here still has to be among them when that list is on.

The [reports of the company's own PostgreSQL](report-database.md) come from a service of this kind, which is in the server's image.

Each entry is a whole origin, without a path. The server doesn't start with one it can't read. Everyone who administers the installation can then connect that server. Only a connector at one of these origins can lead the server to another of them, such as the company's own sign-in server. A [backup](backup.md) never brings this setting back by itself.

## What is stored

What signs in to a service is encrypted under the installation's `server.key`, for that connector only. No page, log, event, error or history entry gets it. The [team history](postgres-team-history.md) records `connector.connected`, `.reconnected`, `.updated`, `.checked`, `.renamed`, `.removed` and `.access`, with the actor and the names of the connector and, where applicable, the agent. `connector.screens` says who allowed or stopped its cards, and the origin they come from. What a card read or asked for says that it was a card. It also records each reading that was sent (`connector.used`) and each decision on a request (`connector.action`), with who asked, the agent, the connector, the tool and the outcome, and what the card said may have come before it: code, or a file, a document, a web page or a service, never which one. A reading in a routine's run and a decision on what one asked for say so, under the person it ran for. The owner and administrators see these for private conversations too, without anything that was said.

The receipt of a [request to connect](#asking-again-after-a-lost-answer) holds no key, address or name. It holds a mark of them made with a key that comes from `server.key`, which isn't in the database or its backups. So a copy of the database is no help to try guesses of the service's key, and two requests with the same key have different marks.

An answer with a [card](#a-form-or-a-diagram-in-the-answer) keeps which tool it read and with what arguments, in `connector_screens`. What the tool answered, the service's page and what someone types there are never stored, and no log or history entry has them. What the page asks to change is a request like any other, and is stored as one: `tool_approvals` holds the last one of each card. The ones before it, with their arguments and how each ended, stay in `connector_screen_requests` and go when the conversation or the person's data does.

The arguments of a request stay with it in `tool_approvals`, and only the person who asked reads them. The server discards the rows after the answer. For read tools with a cursor, it can keep a nextCursor from a complete JSON result in memory for 30 minutes after publishing. To continue, the agent repeats the same filters and page size with `"cursor":"popos:continue"`. A fresh reading omits the cursor. Only the same person, agent, conversation, thread, grant, sign-in and tool can resume. Routines cannot resume. Each server holds up to 256 positions and loses them on restart. A missing position returns an error without calling the tool. What the agent wrote from them stays in the conversation. Migration `0057_connector_use.sql` adds the new kinds of request, outcome and receipt.

## Verification

```bash
npx vitest run test/remote-mcp.test.ts test/connector-catalog.test.ts test/agent-service-tools.test.ts
npx vitest run test/connector-screen.test.ts test/connector-screen-ui.test.tsx
npx vitest run test/connect-service-tab-ui.test.tsx test/connect-service-made-once-ui.test.tsx
POSTGRES_PROOF=1 npx vitest run test/postgres-connectors.test.ts test/postgres-connector-made-once.test.ts test/postgres-connector-use.test.ts test/postgres-connector-screens.test.ts
POSTGRES_PROOF=1 npx vitest run test/postgres-web-connectors-ui.test.ts test/postgres-web-connector-use-ui.test.ts test/postgres-web-connector-screens-ui.test.ts
```

The service is a server the tests start (`test/helpers/fake-remote-mcp.ts`), with an OAuth server of its own. No real service or AI provider is called. The last three files need the build and Chromium. With `CONNECTORS_UI_SHOTS=<folder>` they save pictures of the screens.
