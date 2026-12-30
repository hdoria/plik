# Agent computers

The runner gives agents an isolated place to run code, convert files and work on large spreadsheets. It is a separate program from the server. The [decision](adr/0016-computador-dos-agentes.md) explains the choices.

> It is off until someone connects a runner and turns on the agents that may use it.

## What it is made of

| Container | What it does | Network |
| --- | --- | --- |
| `link` | Checks the boxes, and asks the server what to do | The Compose project's own |
| `code-1`, `code-2` | Run code, one environment each | None |
| `desk-1` | Holds [a desktop](#the-desktop), only with the profile `desk` | None |
| `out-1`, `out-2` | Take what the code of one box sends to the internet, only with [the profile `network`](#start-the-ways-out) | One of its own each |
| `end-1`, `end-2` | End a way out when its environment ends, only with the same profile | None |

Nothing in it holds the Docker socket, and only the link has the runner's key. A box has Python with pandas, openpyxl, python-docx, pypdf, matplotlib and requests, Node, curl, git, LibreOffice, Poppler and SQLite. It can't install anything else while it has no network.

A box shares the kernel with the machine, so keep the machine's kernel up to date. If that is not enough for you, run the runner on a machine of its own.

## Build and check

You need Docker with Compose, on Linux with cgroup v2.

On the machine, crashes can't go to another program. Ubuntu and some other systems send them to one that runs as root, outside the box, with data the code chooses. The check refuses the boxes until you turn that off:

```sh
echo 'kernel.core_pattern=core' | sudo tee /etc/sysctl.d/60-popos-runner.conf
sudo sysctl --system
```

This changes the whole machine: a program that crashes there, in a container or not, no longer makes a report.

If the value comes back after a restart, disable the service that sets it. On Ubuntu that is `apport`.

Then, from the root of the repository:

```sh
docker build --file docker/runner/Dockerfile --target link --tag popos-runner-link .
docker build --file docker/runner/Dockerfile --target code --tag popos-runner-code .
docker compose --file deploy/runner.yaml up --detach code-1 code-2
docker compose --file deploy/runner.yaml run --rm link node link.ts check
```

The last command says whether each box is closed, and exits with 1 if one isn't. A box that an agent is using says `in use`: it was checked when it was opened. Once you have a [`runner.env`](#connect-it-to-a-server), add `--env-file runner.env` to the last one, or it says that the addresses for the network are missing.

```
code 1: closed
code 2: it reaches: a way to the network, network interfaces
```

A box that isn't closed is never used. While the link is connected to a server, it checks such a box again every minute, and one that didn't answer too. Don't mount a volume in a box: files in it would pass from one environment to the next, and the check refuses it. Don't give a box a device, or let it share processes or shared memory (`devices`, `pid`, `ipc`) with another container either: the check can't see all of those.

## Connect it to a server

It needs a server [on PostgreSQL](server.md). The owner and administrators do this in **People and roles**, under **Agents' computer**:

1. Choose **Connect a computer** and give it a name. The page shows the runner's key once. The server keeps only its hash.
2. On the runner's machine, save the lines the page shows in a file only you can read, such as `runner.env` with mode 600:

   ```sh
   POPOS_SERVER_URL=https://popos.example.com
   POPOS_RUNNER_KEY=popos-runner-...
   ```

   If the page warns that the program can't use the address, change it to the one people open, with `https`.

3. Start it:

   ```sh
   docker compose --env-file runner.env --file deploy/runner.yaml up --detach
   ```

4. On the page, choose **Test**. The server opens an environment, runs a small sum in it and closes it.
5. Turn on the agents that may use it.

A person also needs the permission to use the agents' computer (`use_computers`), which no member has until a [role](postgres-administration.md#permissions) gives it. The owner and administrators have it.

The link calls the server, so nothing has to reach the runner's machine. It uses `https`. It accepts `http` only for a name inside your network, such as `http://server:7337`, and it never follows a redirect. One link uses a key at a time: a second one with the same key waits. A server takes up to five runners.

If the server is behind a proxy, let requests to `/runner/` take 60 seconds and carry 33 MB, and let `/runner/live` become a WebSocket, which the [desktop](#the-desktop) needs. Caddy already does. In nginx, add this to the site, with the server's own address:

```nginx
location /runner/ {
  proxy_pass http://127.0.0.1:7337;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header Connection "";
  proxy_read_timeout 60s;
  client_max_body_size 33m;
}

location = /runner/live {
  proxy_pass http://127.0.0.1:7337;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 60s;
}
```

Keep the two `X-Forwarded` lines in both. nginx takes none of the site's own headers into a part that sets any, so without them a visitor could say to be at another address each time, and the server would never count their wrong guesses together.

To see what the link says, run `docker compose --file deploy/runner.yaml logs link`. It never writes the key, a command or a file there.

| The page says | What to do |
| --- | --- |
| Not connected | See the link's log. A wrong key, a wrong address and a second link with the same key each have a line of their own |
| Not isolated | Run the check above on that machine. It says what each box reaches |
| An environment didn't answer the check | Wait a minute, since the link checks it again. If it stays so, see whether the box is running with `docker compose --file deploy/runner.yaml ps` |
| No internet | Start its program again. See [When the internet is out](#when-the-internet-is-out) |

When you update the server, build the images again from the same version and start the runner again. A runner without the ways out, or without the containers that end them, doesn't say it has one, so no agent asks for the internet, and the rest works as before. A server refuses a link whose question it can't read, and that link's log says `The server doesn't answer. Trying again`.

## Who may use it

An agent uses a computer only while all of these hold: a runner is connected, an administrator turned it on for that agent, the person who asked has the permission and may see the agent, and agents aren't paused. The server checks all of it in the transaction that hands each step to the runner, and again every 5 seconds while the environment is open, between steps too. When one stops being true, the environment ends with everything in it.

The [history](postgres-administration.md) records who connected and removed a runner, who changed an agent's access, and each time an agent used one. It never records what was run.

## The network

A box never has a network of its own. An environment can be opened with a way out: an address inside the box (`127.0.0.1:3128`) whose bytes go to the link, over the folder the two share, and from there to the box's own `out` container. The check of the boxes finds such a box as closed as any other.

> It is off. The operator [starts the ways out](#start-the-ways-out) and turns it on for the installation, and then a person still approves it [for each answer](#ask-for-the-internet).

For each connection:

1. The way out reads where the code wants to go, and nothing more happens until the link says so. The link asks the server. The server checks again [who may use the computer](#who-may-use-it), then the installation's [allowed destinations](postgres-destinations.md). If the person or the agent may no longer use it, the environment ends.
2. The link finds out where the server's own names lead. While it can't, [nothing goes out](#when-nothing-goes-out). With its yes, it tells the way out which addresses to refuse besides the private ones.
3. The way out looks the name up once. When any address it gives is inside, the connection is refused. It connects to the address it checked, and never looks the name up again.

### Why it is apart

The way out reads what anyone on the internet wrote, so it has neither the runner's key nor a box's folder. It runs as a user of its own, with its own limits, on a Docker network with no other container on it: not the other way out, the link, the server or the database.

- **The link believes nothing it says.** It calls and the way out answers, in short messages with a deadline each. The link counts the bytes, sets the pace and asks the server by itself. A way out that lies, stops or never ends what it says loses that connection, and the rest goes on.
- **It serves one environment,** and ends with it. Docker starts it again. When it dies in the middle, that environment has no network until it ends, and the others don't notice.
- **Something else ends it.** The `end` container beside it does, and tells the link that nothing of it is left. Until it says so, that box gets no network, and works without. It has no network, no key and nothing from outside to read, and the way out can't reach it.
- **What this doesn't stop.** The way out says where a connection goes, checks the address and connects. If someone took that program over, none of this could be trusted until the environment ends, but it would still have no key and nothing of the other box. [What that means](#if-a-way-out-is-taken-over) is below.

### Start the ways out

They are in the Compose profile `network`, which is off. Without it, the runner works as it always did and no agent can ask for the internet. To turn it on, add these lines to `runner.env`, with [your own addresses](#the-public-addresses-to-refuse), and start the runner again:

```sh
COMPOSE_PROFILES=network
POPOS_REFUSED_ADDRESSES=203.0.113.7, 2001:db8::/32
```

Without the second one, or `none` written out, the ways out start and nothing uses them. The link's log says so: `Nothing runs with a network until POPOS_REFUSED_ADDRESSES has [...]`.

The link's log says `code 1: has a way out` within a minute or two, and `lost its way out` when one stops answering, or when what ends it does. This only makes it possible: the server has [a setting of its own](#ask-for-the-internet).

To turn it off, take out the line `COMPOSE_PROFILES=network`, remove the ways out, since Docker Compose leaves running what a profile started, and start the runner again:

```sh
docker compose --env-file runner.env --profile network --file deploy/runner.yaml rm --stop --force out-1 out-2 end-1 end-2
```

If [the server's setting](#ask-for-the-internet) stays on for other computers, also remove this one on the page and [connect it](#connect-it-to-a-server) again, with the new key. Otherwise the page goes on saying that [its internet is out](#when-the-internet-is-out).

### When the internet is out

The server keeps with each runner when it was first seen with a way out (`runners.network_seen_at`). From then on, when none of its ways out has answered for a minute, its internet is out. Before that, the link takes up to two minutes to notice and to say so.

- **The page** says **No internet** beside the computer, and what to do.
- **The server's log** has a line when it goes out and one when it comes back, with the computer's name. After the server starts again, it says once more what is still out.
- **The agent** still runs code. When no other computer has the internet, it can't ask for it, and says that whoever administers the installation has to look at the computer. Someone who approves an earlier request reads the same, and the card waits. So it is for an answer that was waiting for its turn when the way out stopped: it doesn't say that the computer is busy.

[Start the runner again](#limits) to have it back. If it doesn't come, read the link's log.

Nothing of this is said:

- **Of a runner that wasn't seen with the internet.** The server doesn't know whether it should have it. That is how every runner starts, also one that was connected before the server kept this.
- **While the runner isn't connected.** The page says that instead.
- **While [the setting](#ask-for-the-internet) is off.** Turn it off to go without the internet everywhere. The server says nothing from the moment it starts with it off.

The server can't tell a way out that stopped from one that someone stopped on purpose. So a runner that is to go on without it, with the setting on for others, has to be removed and connected again: it is then a new one, whatever its name.

A link from an earlier version is watched too. Only an answer that was waiting for its turn may still hear that the computer is busy or doesn't answer.

### If a way out is taken over

It lasts only as long as the environment it was taken over in. Then it is ended from outside, with all it had started, and the next environment gets another one. The link also has every way out ended when it starts, since it doesn't know what they did before.

Nobody else checks what it does with its connection. So, until that environment ends:

- **It has the internet** beyond what goes through the link. The limits of bytes and pace, and what the server takes back, hold only for what does.
- **It sees where that environment's code goes,** and reads and changes what goes over plain `http`. What goes over `https` it can't read.
- **The place is the one it says.** So the allowed destinations don't hold, and the team history and what the agent hears of a refusal may be wrong.
- **It is told the addresses to refuse,** with each connection.
- **It reaches what the machine publishes,** as any container does: the ports of the machine and of other containers that are open to it. Only a firewall, or a machine of its own for the runner, keeps it from those.

While the link is stopped, nobody ends a way out. So stop the whole runner, and not only the link.

You can also make the ways out again yourself, whenever you doubt one. It ends the network of the environments that are open:

```sh
docker compose --env-file runner.env --profile network --file deploy/runner.yaml up --detach --force-recreate out-1 out-2
```

### Where it may go

| Where the code wants to go | What happens |
| --- | --- |
| A site on the internet, on port 80 or 443 | It goes, unless the installation has a list and the site isn't in it |
| Another port | Refused, unless the list names it with the port |
| A private address, another container, the database, Tailscale, the cloud's metadata | Refused, whatever the list says, by address or by a name that leads there |
| The PopOS server, by the name the link calls and by the one people open | Refused, whatever the list says. So are the addresses those names lead to |
| The PopOS server by another address, as one behind a CDN has | It goes as to any site, unless you [name it](#the-public-addresses-to-refuse) |
| Another public address of the runner's machine or of your network | The same |
| A redirect | It is a new connection, so it is checked as one |

The programs in the box find the way out in their usual variables (`HTTPS_PROXY` and the like). curl, git, pip, npm, Python and Node read them. A program that doesn't has no network. Only TCP goes out: no UDP, and no ping.

| Limit of an environment | Value |
| --- | --- |
| Sent and received, together | About 1 GB, counted ten times a second. Past it, everything open is cut and nothing else goes |
| Connections at once | 32, with the ones that wait. Each carries one request of plain `http`, with up to 200 headers, and then it is closed |
| New connections | About 20 a second, 2 questions to the server at once. One that is over sooner holds its place for a tenth of a second |
| Time to connect | 10 seconds |
| Time with nothing said, by the code or the site | 5 minutes. Then the connection is closed. The program sees it close, and neither the agent nor the log is told why |
| Time after the site has said it all | With `https`, 10 seconds with nothing said by the code. With plain `http`, half a second, since the one request has its answer. Then the connection is closed in the same way |
| Time to send the head of a request | 10 seconds. The answer has no other limit of its own |

- **What git reaches.** `git clone` works for a public repository over `https`. When git is sent on to another place, or a submodule is there, that is a new connection and is checked as one. A private repository fails at once, since the box has no password to give and nobody to ask. So does one over `ssh`, which the box doesn't have. A clone has to fit in [the disk of the environment](#limits), history and all. One that doesn't, or that the limit of bytes cuts, fails and leaves nothing behind. `--depth 1` brings only the last version.
- **What isn't checked.** The way out knows the site's name and nothing of what goes over `https`. A site that serves others from the same address can take the code to one of those. Over port 443 any protocol passes, not only the web's, so someone outside can keep a live terminal in the box while a script runs.
- **Whoever stops talking early.** A program that closes its side of the connection right after it asks, as `nc -N` does, may get a 502: the link takes it for one that left.
- **When the list changes.** A connection already open goes on until the script ends or the environment does. The next one follows the new list.
- **What stays.** Neither the link, the way out nor the server writes where the code went. The [team history](postgres-destinations.md#when-something-is-refused) has only what the installation's list refused: the site and never the path, each place once, and up to 10 for each environment.

### The public addresses to refuse

The runner finds out by itself only where the server's names lead. The rest is yours to say, in `POPOS_REFUSED_ADDRESSES`:

- **The server's own public addresses, IPv4 and IPv6.** Behind a CDN or a proxy that others share, its name leads to them and not to the server. The link then refuses the CDN's addresses, and with them any other site that answers there, but it doesn't know the server's.
- **The ones its names don't always give.** Some name servers answer with a few addresses out of many, or with other ones for each place. An address the server left also stops being refused, so keep it here while something of yours still answers there.
- **The runner's machine's.** The runner can't see which they are. A connection to one of them comes from Docker's private network, so it may get past a firewall, or a rule of a service that trusts the local network, that would stop someone on the internet.
- **Any other of yours that trusts this machine.**

It takes addresses and ranges, never names. When there are none, as with a server and a runner that only a private network reaches, write `none`. The link doesn't start with something it can't read.

### When nothing goes out

The link keeps the code from every address that the server's names lead to. When a connection asks, it looks up the server's two names, the one it calls and the one people open, both as its own machine does and by asking the name servers for IPv4 and IPv6. It believes the answers, or that there was none, for a second, so an address the server moves to is refused as soon as the name servers say it.

- **One of the two questions fails** (SERVFAIL, REFUSED or no answer in time). Every connection gets a 502, and one a second later asks again. A domain whose name servers always fail for IPv6 has no network in its computers until that is fixed. Saying that there is no IPv6 address isn't a failure.
- **The name servers say that there is no such name, and the link's machine knows it,** as with one written only in its `/etc/hosts`. The network works.
- **The name servers fail for both IPv4 and IPv6, and the link's machine knows the name.** The network works when they said something of it before, which is still refused, or when `POPOS_REFUSED_ADDRESSES` has an address. Otherwise every connection gets a 502, since the machine's list may differ from what the internet knows. `none` isn't an address.

## Ask for the internet

With this on, an agent that can't do what was asked without the internet may ask for it. The person who asked reads why on a card and approves or refuses. It is off until the operator sets this in the server's environment and starts it again:

```sh
TUCANO_AGENT_NETWORK=1
```

Only `1` turns it on. Both Compose files pass it to the server: from `.env` beside `docker-compose.yml`, and from the installation's `server.env` with `deploy/compose.yaml`. In the Helm chart it is `config.TUCANO_AGENT_NETWORK`.

It also takes a runner with [its ways out started](#start-the-ways-out). With none, no agent asks.

> Don't turn it on yet. What it costs was measured ([#529](https://github.com/hdoria/popos/issues/529)), but someone who didn't write it still has to test it.

1. The agent calls `use_network` with its reason, up to 300 characters. Its answer ends there, with a fixed sentence and the card, and without the files a script made. In a channel, only the person who asked sees the reason.
2. The person approves. The answer starts again from the beginning, on an empty computer with the internet and the files that went with that message, its own and those [chosen from the conversation](postgres-agents.md#a-file-already-in-the-conversation). The card goes with it.
3. The answer ends, and the internet with it. The next message has none.

- **One yes for the whole answer.** It opens any public site, within [the rules above](#the-network), and not one site at a time. The card says so, and what can be sent out.
- **What can go out.** The files that went with the message, what was said in the conversation that the agent reads, in a channel by other people too, and the agent's own instructions. The answer with the internet doesn't get the person's notes, what the agent remembers there, or what became of what it proposed. It reads no wiki, document, recipe, earlier thread, connected service or web page, and it proposes nothing.
- **When it may ask.** While it may run code, before it reads anything else. After a script it may ask too. After the wiki, a document or a service it can't, so what is written there doesn't choose to open the internet.
- **What the card says came before.** That code may have run in the conversation, or that an agent may have read a file, a document, the wiki, a web page or a service there, for this answer or an earlier one. What was written there can shape the request, and what an answer quoted from it is in the conversation, so it can be sent out. The wiki counts here and [not on the card of a service](postgres-connectors.md#approve-a-change). The notice doesn't tell of what an earlier answer took from the person's notes or from another thread.
- **Who decides.** Only the person who asked, within 24 hours. Someone who may no longer use a computer, or an agent that may not, ends the request as `revoked`. So does turning the setting off. With no computer connected that has a way out, none free, or no room for one more answer, the approval is refused and the card waits. So it is while the person has another computer open, or another answer with the internet.
- **How long the approval lasts.** 24 hours. An answer that only comes to start after that, because the server was stopped for instance, opens nothing. It ends as `approval-late`, and the agent says to send the message again.
- **During the answer** the server checks the person, the agent and the setting again before each round, and on each connection.
- **Another attempt** at that answer has no internet and runs nothing. To try again, send the message again.
- **What the agent hears.** When a script couldn't reach a place, the agent gets the place and why, and can say it.
- **Afterwards.** The [team's history](postgres-team-history.md) says who approved the internet for an answer of which agent, and which computer was used with it, never why. The reason stays with the request (`tool_approvals.args`) and goes when the conversation does. A later request to a connected service in that conversation says that something from outside may have been read before.
- **On a phone** the card doesn't show yet. It waits, and is decided on the computer.

Migration `0105_agent_asks_network.sql` keeps on the reply that it had the internet, which only an attempt that answers an approval can have, and adds the end `approval-late`.

## In an answer

While it answers, the agent may write a bash script and get back what it printed. It uses this to add up a spreadsheet, read a document or check something by running it. No one approves a script: unless the person [approved the internet](#ask-for-the-internet), it runs in a place with no network, and nothing leaves it but what the agent reads and the files it attaches to its answer.

- **The files it gets.** Whoever writes the message ticks **Send the files to {name}**, for that message only. The option says what it covers. When every agent the message calls has a computer, the computer takes files of any kind except ZIPs shared as text. A message carries up to 6 files of 5 MiB each and 10 MiB in all. With ZIP reading enabled, the archives, pictures and PDFs together must also fit the inline limits of 3 files and 8 MiB. They go to `/work`, under their own names. Pictures and PDFs also go to the AI provider itself, under [the rules they already had](postgres-agents.md#files-sent-to-an-agent). Of the others, the provider gets the names and what the script prints. With more than one such agent called, the option also says that only one at a time runs code, and that another answers without it meanwhile. When what they can open changes before the message goes, one of them is archived or taken out of the channel, or another that the message names is restored, the tick goes with it, on the screen and at the moment of sending, and a screen reader says why. Files already in the conversation go there too, once the person [chooses them](postgres-agents.md#a-file-already-in-the-conversation).
- **When one of those agents has no computer,** it depends on what is attached. With a document, the option says that the agents with a computer get every file there except ZIPs shared as text, and the others get pictures, PDFs and [the text of documents](postgres-agents.md#documents-sent-to-an-agent). With only pictures and PDFs to send, nothing goes to a computer. The agents are told what they can't open.
- **How long it lasts.** The computer opens with the first script and ends with the answer. The next script of the same answer finds what the last one left. The next answer starts with an empty one, so to go on with a file, [choose it from the conversation](postgres-agents.md#a-file-already-in-the-conversation) or send it again.
- **The files it gives back.** With a script, the agent names the files to attach to its answer. The server takes them once the script ends well, and writes them with the message. An answer that never goes out leaves none. When a later script names the same file, the one before is dropped, even if the script fails or the new one can't be taken: the agent hears that it isn't attached, and it isn't. Whoever reads the message opens them, as with [any file an agent makes](postgres-agents.md#files-the-agent-makes), and they go when the conversation is deleted. When they don't all fit in [the room for files](server.md#sending-files-and-retrying-a-message), none goes, and the answer says so.
- **ZIPs sent by a person.** With [permission to share ZIP contents](postgres-agents.md#zip-attachments), the server gives the agent a list of names, sizes and readable text. The archive stays off the computer. This permission applies only to incoming files.
- **What can be attached.** Pictures (PNG, JPEG, GIF, WebP), PDFs, text (txt, md, csv, tsv, json, yaml, log) and Office files (docx, xlsx, pptx), when the bytes are what the name says. Web pages, programs and archives are refused under their own names. An Office file goes only when every part it lists, and what each is tied to, is one the server knows. So macros, controls, embedded objects and attached templates are refused, and so is a part it doesn't know. A file with two parts of the same name is refused too, since each program would open its own. The agent is told why.
- **What isn't checked.** The server reads those lists, not what is inside. An Office file is an archive too: a part it doesn't list goes with it, and only comes out if someone unpacks it. A spreadsheet made there keeps its formulas and its links to other files and addresses, unlike one the agent writes without a computer. Open it with the care you would give a file from someone else.
- **What ends it before.** The person stops the answer, the answer runs out of time, the server stops, or [someone may no longer use it](#who-may-use-it).
- **One source.** An answer that ran a script reads no [connected service](postgres-connectors.md#in-an-answer) and no [web page](postgres-agents.md#reading-a-web-page), and one that read either runs nothing. A script goes with the wiki, documents and skills, never with a search of the person's notes or of earlier threads. An answer that starts over, because a page it had read was edited, forgets what it ran and counts as new. This keeps text from outside from choosing what runs, and what is in a file from going to a service.
- **No action by itself.** After a script, the agent can't propose a channel, a to-do, a routine, a page of the wiki or a document in that answer. It can still ask for the internet, and to change something in a connected service, which a person reads and approves. The card then says that code may have run before, since what is written in a file can shape what the agent asks for. Once decided it still says so, as what happened, and [so does the history](postgres-connectors.md#what-is-stored). It says so when this answer ran a script, and when another of the same conversation asked to run one, however long ago. A file, a document, a web page or a connected service the model read has [its own notice](postgres-connectors.md#approve-a-change). The card says nothing of what came from another conversation, through the person's notes or the wiki.
- **Where it never runs.** Routines, answers to messages that called no one, and new attempts at an answer, except the one that starts when the person [approves the internet](#ask-for-the-internet).
- **One for each person.** While an answer to someone has a computer open, their other answers don't get one, so nobody takes every box. This includes two agents called in the same message: the second is told that the computer is in use. Neither is told that it is this person's, since in a channel others would read that they have another conversation going.
- **When there is none.** With every box in use, or with the computer gone, the agent is told so and says it in the answer. The server never repeats a script.
- **What stays afterwards.** The box forgets everything. The server saves neither the script nor what it printed: both are in its memory while the answer is written, a few seconds more at most, and go to the AI provider as part of it. What the agent attaches or copies from there does stay, in its answer or in the arguments of what it asks of a connected service (`tool_approvals.args`).

| Limit | Value |
| --- | --- |
| Length of a script | 20,000 characters |
| Time of a script | 2 minutes, less when the answer has less left, at least 10 seconds |
| Output that goes back to the agent | 6,000 characters of each of the two streams. The middle of a longer one is left out |
| Files attached to an answer | 6, up to 5 MB each and 10 MB in all, as in any message. The agent is told of the ones there is no room for, and the script runs all the same |
| Scripts in an answer | They count as [lookups](postgres-agents.md#limits-of-an-answer-that-looks-things-up), 12 in all |

While the reply waits for its script, the person who asked sees **Running code** on the web, desktop, Android and iPhone. The label clears before the model's next round. **Stop** cancels the reply and closes its computer. The receipt of the round says `run_code`. Migration `0094_agent_runs_code.sql` enables that receipt and records whether the person agreed to send files.

### Commands that outlive a reply

The [Tucano reference](https://github.com/eduwxyz/tucano/commit/74fc333664e49e21221ca274f1c588bdb328e64d) detaches the command, keeps its output and exit code with the command, and shows a waiting line with elapsed time and its own Stop. It watches the command again after restart and calls the agent back with the result. The work stays open while the command runs. In the reference, pausing can defer the callback while the command continues. [PopOS #1311](https://github.com/hdoria/popos/issues/1311) requires a pause to stop the command.

PopOS currently keeps the reply running until its script returns. The command uses the box's memory limit and script deadline, with one environment per person and at most the configured number of boxes in the installation. Stop, lost access, archiving the agent and pausing agents end the active environment. Work that was still queued can start after a restart. Work that had already started is interrupted, and the runner closes environments the restarted server no longer holds.

Finishing #1311 requires two persistent handoffs. The isolated runner must retain the command's identity and completion across a server restart. The [agent work loop in #142](https://github.com/hdoria/popos/issues/142) must consume that completion and commit one continuation of the same work, with fresh access checks and a record of completed actions. The current queue can claim an unstarted reply and preserve an approval or question in PostgreSQL. The active round, its output and the runner lease are transient. A receipt records that a tool was requested and cannot serve as a record of where to resume. Those gaps leave the detached command, its stop control, and the work's open state after a reply pending.

## When the connection drops

If the server or the link goes away for 60 seconds, each ends what was open. The server never repeats a step by itself.

A step can also be lost on its way when the connection drops for a moment. Each time the link asks what to do, it says which steps came with the last answer. The server fails the ones that didn't come, and their environments end. A step that came goes on.

A link from an earlier version doesn't say it. It works as it did, but a step lost on its way to it fails only when its time runs out: a bit over a minute to open an environment, two for a file, and the script's own time and 30 seconds more for a script. To change that, build the images again from the server's version and start the runner again.

A [restored copy](postgres-restore.md#connecting-the-agents-computer-again) has no runner, and no agent has access.

## Live lines

A step is a question with one answer. What goes on by itself, as the screen of [an agent's desktop](adr/0021-area-de-trabalho-dos-agentes.md) does, needs a line that stays open, with bytes both ways. The server asks for one with the step `attach`, and gets a stream.

> Only [the desktop](#the-desktop) has something to have a line to: `screen`, `hands` and `agent`. A box for code says `missing`.

1. The server gives the link the step, with the environment and the name of what it wants a line to: lowercase letters, digits and hyphens, up to 32.
2. The link asks the box. When the box says yes, its connection is the line from then on. When it says no, the link answers the step as it does any other.
3. The link calls `GET /runner/live?job=<step>` at the server, as a WebSocket, with its key in the `Authorization` header. The server checks the key, and that it gave that very step to that very link and nobody took it yet. Only then does the connection become one. It has 30 seconds, and works once.

What the two sides may count on:

- **Bytes, in order, and nothing else.** Neither the link nor the server reads them, and no log has them. Where one image ends and the next begins is for who writes them to say.
- **Whoever doesn't read holds back whoever writes.** About 1 MB may wait to be read in each direction, besides what the machines' own sockets hold. A line that is full doesn't hold back another, so what must arrive at once has a line of its own.
- **An end and a cut are different.** When a side ends the line, all it wrote before arrives, however slow the line or whoever reads, and the other sees an end. The line is then over for both: what the other was still sending is lost. When the line breaks, it closes with no end. It never fails with an error, and says nothing of why.
- **It ends with the server.** When the server stops, or dies, the line closes at once on both sides. The environment ends when the link hears from a server that knows nothing of it, or after 60 seconds with none. A machine that disappears without closing its connections is noticed in up to a minute.
- **A cut takes nothing back.** What had already left may still reach the box, even once another line is open there. So whatever must not act late has to say so itself: each click and key of [the desktop](#the-desktop) carries the number of the turn it belongs to, and the box refuses one of a turn that is over.
- **It never comes back by itself.** Whoever still wants it asks for another. That goes through the checks again.
- **Caddy cuts it when its settings change,** as when `new-client` adds a company to the same machine. nginx keeps it. The [desktop](#the-desktop) asks for another with the next picture or act. In the [proof](#the-proof) both proxies took their new settings and had a new line within 0.2 seconds. What a person was doing at that very moment may not be confirmed, and the page then says so and waits.
- **It is cut with the environment:** when the computer closes, when its time is over, when the runner's key is taken away, and when [someone may no longer use it](#who-may-use-it), which is checked every 5 seconds also with no step under way.
- **A line that can't be had leaves the environment as it was,** unless the runner is away or the environment is gone.

| Limit | Value |
| --- | --- |
| Lines to one environment | 8. The next is refused as `crowded` |
| Bytes in one message of the WebSocket | 64 KB. A longer one closes the line. Nothing is compressed |
| Time with nothing heard from the other side | 45 seconds. Each says every 15 that it is there |

A link from an earlier version doesn't know the step. Build the images again from the server's version before you start the desktop.

## The desktop

`desk-1` holds a screen with a few programs: files, documents, spreadsheets, slides, text, PDF and pictures. A person uses it, and later an agent will too, in turns. The [decision](adr/0021-area-de-trabalho-dos-agentes.md) explains why, and what each part of it still needs.

> No agent uses it yet: only people do, on [the agent's page](#on-the-agents-page). The box can already [read and act in words](#read-and-used-in-words), and nothing on the server asks it to.
>
> **Starting one gives a desktop to every agent an administrator already let use a computer.** There is no separate choice. If the server is behind nginx, [its settings](#connect-it-to-a-server) need the part for `/runner/live` first.

```sh
docker build --file docker/runner/Dockerfile --target desk --tag popos-runner-desk .
docker compose --profile desk --file deploy/runner.yaml up --detach desk-1
docker compose --file deploy/runner.yaml run --rm link node link.ts check
```

> **Close the desktops before you update the images,** on each agent's page. Compose may start the new desktop before it stops the link, and what changed on the old one is lost. Stopping or removing everything is safe: the link stops first, and Docker gives it five minutes to keep the files. For that, Compose has to be 2.20.2 or later.

It is as closed as a box for code, and the same check looks at it. What is different:

- **It runs a list of programs and nothing else.** There is no shell, no interpreter and no terminal its user can run, and nothing can be run from the folders it writes in. The image takes every other program from that user, also one that an update brings, and the check looks again in each box before it is used. To add one, put it on the list (`src/runner/desk/programs.ts`).
- **Macros are off,** and whoever opens a document can't turn them on.
- **The screen isn't the programs' own.** Another user has it, with the hands and the pictures. The programs can't stop it or read its files. They can do on the screen what any program can, such as reading what is typed in another window. So a program that a file took over sees the rest of that use, and nothing of the next one that starts empty.
- **It has no network,** and no way out.

Its keyboard is an American one with 233 more letters and signs on keys of their own: all of Portuguese and of most languages written in Latin letters (`src/runner/desk/letters.ts`). Any other character can be typed too: Greek, Cyrillic, Arabic, Hebrew, ideograms, emoji, Vietnamese, the Romanian ș and ț with a comma, accents apart from their letter, the non-breaking space, arrows, and signs such as − ≤ ≥ ≠. Each is lent one of 11 spare keys (`src/runner/desk/spare.ts`) and keeps it until eleven others have needed one, so that a program that is late still finds it there. It takes 60 milliseconds instead of about 5. After the end of a line, the box waits until neither the program in front nor the screen has anything left to do, up to a second, because LibreOffice sets that aside and goes on with the letters that already wait. The screen repeats no key that stays down. One request to type carries up to 2,000 characters, 250 of them slow: ends of lines, and what is lent a key.

Whoever uses it has a number, the turn, which only goes up. The server says who is next with the step `pass`, and whether the screen has to start empty. From that moment the box refuses the turn before. To start empty, in this order:

1. The box asks the programs to close, as a person would, and waits up to 15 seconds while they work, so that a document being saved gets there. Once those that are left use almost no processor for 0.3 seconds, it waits no longer: nobody sees the screen meanwhile, so a question about saving has nobody to answer it. What refuses is ended, and what wasn't saved is lost. That includes a save asked for so shortly before that it hadn't begun: the file stays whole, as it was, and one that is new isn't there.
2. It ends everything that runs there, the screen too, and sees that none is left.
3. It throws away what the programs wrote, all but the files and folders in the person's folder (`/work/Files`). Links and names that begin with a dot go too, because a program could read those by itself, and no file there stays one that can be run.
4. It starts the screen, the windows' frames and the bar again, as at the opening, and only then says that the turn may begin.

When it can't confirm one of these, the box ends the environment, and nobody gets that screen.

A handover takes about a second when the programs close by themselves, and up to about two when one asks whether to save. One that is saving takes longer. On a slow machine its steps may add up to 85 seconds. The link waits a bit over twice that, 180 seconds, because the one before may still be under way. Whatever asks for `pass` at the server has to wait longer than the link does, and ask for one at a time: past either limit the environment ends, with the files in it.

Everything is lost when the environment ends, the folder too, unless the server asked for the files [to be kept](#its-files). For that the box does two things:

- **`keep`** gives them all as one run of bytes, up to 544 MB and 20,000 files and folders, with a digest at the end. It gives nothing that the folder couldn't take back: a file with holes counts whole, and one with several names counts once for each. While the desktop is in use, its programs stand still until the copy is done, so that it is of one moment. The hands wait meanwhile, and the screen doesn't change. As it closes, the programs are ended first, as in steps 1 to 3 above, and nobody has that desktop again.
- **`bring`** puts them back, before anybody has the desktop: whoever asks for it meanwhile waits. What doesn't match its digest, or doesn't fit, ends the environment: nobody gets half of the files.

Only the files and folders of step 3 go in, and the same rule goes over them again when they come back, because the box that packed them may have been taken over. A file keeps the day it was changed, and no other property.

### Read and used in words

An agent sees no picture. The line `agent` gives it what the windows have, in words, and takes what it does with that (`src/runner/desk/agent.ts`). Each request has the turn, and every answer comes with what is there after it.

| Request | What it does |
| --- | --- |
| `look` | Nothing: only says what is there |
| `files` | Says the names, sizes and days of what is in the person's folder, and nothing that is in a file |
| `open` | A program of the bar, or a file of that folder in the program for its kind |
| `front` | Puts another window in front |
| `click`, `scroll` | On an item it was told of |
| `type`, `key` | Where the keyboard goes. The keys are a closed list, with no letters |

What is there is the window in front, item by item, with the menu that is open over it: what each is, its name, its text and where it is. Of the other windows, the program and the title. It has at most 900 items and 24,000 characters, 4,000 of one text, and says when something is, or may be, missing.

- **The programs say it themselves,** by the interface that readers for blind people use (AT-SPI). Its bus is the screen's: the programs can't end it, take its name or start what came with it. The text of a PDF or a picture isn't there.
- **Another process reads it,** as the screen's user, which can do nothing to the program that holds the box. It takes at most 2 seconds of a program that doesn't answer, and is ended at 5.
- **It acts with the person's hands.** Before a click the box reads the window again, takes the pointer there, and asks the screen whose window is under it. If anything isn't as the agent read it, it does nothing and answers `changed`.
- **Of a password field only the name is said,** and always the same word for what is in it, so its length doesn't leave the box either. It takes no text and no key from an agent there, also when the field is out of view: the answer is `secret`.
- **It waits for the program,** until it has nothing left to do, up to 1.5 seconds, or 5 when it opens.

The other answers are `focus`, when there is nowhere to type, a menu has the keys, or a part of the window couldn't be read and nothing sure says where they go, `lines`, when the field takes only one, and `missing`, when there is no such file or no program for it.

### Its files

The link keeps the files of each agent on the runner's own disk, in the volume `kept`, which no box and no way out has. They never go through the server, which writes down on which runner they are and which copy counts.

- **They are kept** when the desktop closes, when somebody's control ends, and every 10 minutes while it is used.
- **A desktop closes only once they are kept.** If they can't be, it stays open and usable, and it says so. Closing it without them is a separate step.
- **The desktop goes back to the runner that has them.** While that one is away, it opens nowhere else.
- **When every desktop is taken, the one that nobody used for the longest closes for the next agent's,** once its files are kept. One with somebody in control never does, and watching doesn't hold it.

- **A new copy takes the place of the one before all at once,** only when it is whole, is what the box said and is on the disk. Whatever fails until then, the one before is still there.
- **Each copy has a number and an id, both chosen by the server.** A desktop opens with the copy the server names. If another one is there, or none, it doesn't open: the link answers `another` and says which one it has. It never opens empty in the place of files.
- **It asks when the copy isn't one the server knows,** because the runner was installed again, went back to an older disk or was removed, or the [database was restored](postgres-restore.md#connecting-the-agents-computer-again). Whoever may use the desktop chooses that copy, or to begin empty, which erases it. When no runner here has one, it says that the machine that had it may be away.
- **When the server doesn't ask for the last copy, the link makes it by itself:** the server stopped answering, refused the key or ended the environment, or the link is being stopped. It has the number and the id of that one beforehand. A desktop that nobody used is left as it was.
- **Only one desktop has an agent's files at a time.** The next one waits until those of the one before are kept.
- **1 GB of the disk stays free,** since the chat and the database may be on it too. With less than that, no new copy is made.

What the server hears when it can't be done:

| Answer | What it means | What happens to the files |
| --- | --- | --- |
| `another` | The copy there isn't the one it named, or there is none | Nothing. No desktop was opened |
| `spoiled` | The copy is no longer as it was written, or no desktop takes it | They stay on the disk, and no desktop opens with them. They may still be of use to whoever manages the machine |
| `no-room` as it opens | They don't fit in the desktop, whose disk is smaller now | They stay. Raise `POPOS_DESK_DISK` back, up to `512m`, and open it again |
| `no-room` when they are kept | The runner's disk is too full | The copy before stays, and so do the files in the desktop |
| `too-big` | More than 544 MB or 20,000 files and folders | The same. Whoever has the desktop can delete some of them |
| `unkept` | The volume isn't there, or can't be written | The same. A desktop with files to keep doesn't open |
| `broken`, `timeout`, `away` | The box stopped, or took too long | The copy before stays, and the environment ends. Opening it again brings that one |

**A last copy that failed can be tried again.** The person doesn't have the desktop any more by then: it only waits to be kept, with its files, until the server asks for the last copy again or closes the environment. When it closes, the link tries once more, and what it can't keep then is lost.

**Whoever manages that machine can read the files,** which aren't encrypted. Encrypt the machine's disk if that isn't acceptable. No backup of PopOS has them.

**The files are erased when somebody erases the desktop or deletes the agent.** The owner and administrators may erase it, also once the agent may use no computer, and the history has it. If the runner is away, it erases them when it is back, even with another key. Taking the computer from an agent, or archiving it, closes the desktop at once and leaves the files for when it is given back.

> Removing a runner in PopOS can leave the files on its machine. [Remove it](#remove-it) says how to erase them, from the page or there.

### Who sees it and takes it

Taking it is stricter than asking the agent for work, because the desktop may have accounts that somebody else opened. The person has to hold all that [a computer](#who-may-use-it) asks for, and be the owner or an administrator. Having made the agent isn't enough. The rule is in one place, `mayUseDesk` in `src/core/postgres/desks.ts`, and the page shows a desktop to whoever the server says has one. A pause of the agents doesn't close it: what is on it is people's.

- **One person is in control at a time, and only they see it.** The others hear who has it. Whoever watches stops at the moment somebody asks to take it, before the box has done anything.
- **It is shown to the others again only when it is given back.** Two minutes without a request from whoever has it, or the loss of their access, leaves it hidden. Then somebody who may take it does, and finds it as it was left, or closes everything without looking.
- **The server checks who asks at each picture,** again just before it goes out, before each group of clicks and keys, and every 5 seconds.
- **The [history](postgres-administration.md) has each opening, each time somebody watches and each time somebody takes it.** It is written first: if it can't be, there is no picture and no control. It never has what was typed or shown.
- **A page that is behind closes nothing.** Closing it, or everything on it, is refused when somebody took it since the page last knew.
- **If the box doesn't confirm that it was passed on, the desktop closes.**

It closes after 15 minutes with nobody using or watching it, and after 12 hours in any case. The limits are in `src/shared/desks.ts` and `src/runner/protocol.ts`. After the server restarts there is none open, and nothing asked of one from before counts for the next.

The page asks for one picture at a time, at `GET /desk/<agent>/picture`, and the answer waits up to 20 seconds for something to change. However many people watch, the box makes each picture once, and is asked for at most ten a second. One that shows what somebody just did may come sooner, so while a person acts there may be up to twice that. What a person does goes to `POST /desk/<agent>/hands`. A click without an answer is never done again, and what already waited behind one that failed isn't done either: a password would go wherever the keyboard was before that click.

An agent's list of desktop files can be cut short. Opening a supported file checks its name directly in the desktop folder, even if the list left it out. It only opens regular files and refuses links, including links in the path to a file.

### On the agent's page

The tab **Desktop** is there for whoever may use it, while a runner with a desktop is connected. It opens the desktop, shows the screen and who else watches, takes it, gives it back and closes it.

Whoever is in control clicks the screen to use the keyboard there, and `Ctrl+Alt+Enter` leaves it. While the keyboard is there, PopOS's own shortcuts don't work.

- **Keys go as they are pressed.** Each repeat of a key held down is one more. On a Mac, Cmd with a letter that programs use (copy, paste, undo, save and a few others) is Ctrl on the desktop, and any other stays the Mac's own.
- **What is pasted is typed there,** up to 20,000 characters, in parts that each fit in a request. The page says how much there is to go, and stops when asked. Right after copying on the desktop itself, pasting there pastes that. Characters that no key makes, such as control characters, are left out.
- **One request at a time.** When one isn't confirmed, the page throws away what waited behind it, says so, and does nothing else until the person looked at the screen and chose to go on.
- **It never starts with a button held.** A page that opens, or goes on after something wasn't confirmed, first lets go of every mouse button and held key there. Otherwise, the pointer could drag what it goes over.
- **It warns before anything is lost.** Closing the programs, or the desktop, loses what wasn't saved, and somebody who has just asked to save should wait until it finishes.

**When the files aren't the last ones known, the page asks before it opens.** It says what it found, and somebody who may use the desktop chooses:

| What it found | What it offers |
| --- | --- |
| Another copy than the last one known, and when it was kept | To use it, to try again, or to begin empty |
| No files, though there were some | To try again, once they are back on the machine or the machine is connected, or to begin empty |
| Damaged files that the server didn't know of | To try again, once they are repaired, or to begin empty |

When the last copy that the server knows is the damaged one, the desktop stays closed and says so. Erasing its files lets it begin again.

**When the last changes can't be kept, the desktop stays open** and the page says so. Closing it tries again, and **Close without keeping** gives up on what changed since the last copy.

**Erase the files** is there for the owner and administrators while the desktop is closed, also for an archived agent and for one that may use no computer now. If the runner is away, the page says that they aren't erased yet.

**Removing a person closes no account they opened on a desktop,** because it is the agent's. When the owner or an administrator removes somebody, the page names the agents whose desktops that person was in control of since the last time they were erased. It can't tell whether an account was opened there. The desktops can be erased with the removal, with everything that others keep on them too. The person loses access first, and the page says which desktops couldn't be erased. The apps for the phone don't show this yet.

Beginning empty, closing without keeping and erasing each ask first and say what is lost. **Cancel** has the focus. If what was asked about changed meanwhile, nothing is done, and the page shows what there is now.

Leaving the page is not giving it back: control ends in two minutes, and the screen stays hidden.

## Remove it

**Remove** on the page ends the key and what is running there. If the runner has files of agents' desktops, the page first lists the agents, as far as this server knows, and asks what to do with them:

- **Erase the files and remove** erases them there first. It needs the runner connected, and nobody in control of one of those desktops. If another agent has files there by then, the server erases nothing, and the page shows the list again. If anything isn't erased, the runner isn't removed.
- **Remove and leave the files** keeps them on the machine. Connect it again, even with another key, and each desktop asks whether to open with them.

Then stop the program on its machine. This deletes every file kept there of the agents' desktops too, and is the way to erase them when the runner can't be connected:

```sh
docker compose --profile network --profile desk --file deploy/runner.yaml down --volumes
```

### Going back to a version without it

A version from before this one doesn't start on a database that has its tables. [`update`](new-client.md#move-to-another-version) puts the database back when the new version doesn't open. After that, the way back is a [restore](backup.md#restore) of a backup made before the update, which loses what was written since. Nothing has to be taken out of the roles first. Stop the runner's program too: its key is no longer known.

## Limits

Set these in the environment of `docker compose`:

| Variable | Default | What it limits |
| --- | --- | --- |
| `POPOS_CODE_CPUS` | `1` | Processors of each box |
| `POPOS_CODE_MEMORY` | `1g` | Memory of each box, with the files it keeps |
| `POPOS_CODE_DISK` | `512m` | Files in `/work` |
| `POPOS_DESK_CPUS` | `1` | Processors of the desktop |
| `POPOS_DESK_MEMORY` | `1536m` | Memory of the desktop, with its files |
| `POPOS_DESK_DISK` | `512m` | Files in the desktop's `/work`, `512m` at most |

With more than `512m` in `POPOS_DESK_DISK`, the check says that the desktop reaches `a folder too large to be kept`, and nobody gets it: files that don't fit in a copy would be lost when it closes.

A box also has at most 256 processes. A command runs for at most 10 minutes and an environment lasts at most 30, or 12 hours on the desktop. A file going in or out has at most 32 MB. When the machine is busy, the boxes get the processor last.

A way out has half a processor, 384 MB and at most 64 processes, and comes after the chat and the database too. What ends it has a quarter of a processor and 128 MB, and uses about 30 MB while it waits.

After an environment ends, its box comes back empty in about 10 seconds. Its way out comes back in less than one, but takes no environment before it has been up for 11 seconds. Docker waits longer each time, up to a minute, before it starts again a container that keeps ending within 10 seconds, and so no environment makes it one of those. Someone who asks for the internet meanwhile gets a box whose way out is ready, or waits up to 25 seconds. A free box goes to whoever came first among those who can use it then, so one whose way out isn't ready goes to who needs no internet. After that the agent reads that the computer is busy, doesn't answer or [has its internet out](#when-the-internet-is-out), and that nothing ran. It never gets an environment without the internet it asked for.

If the Docker daemon itself is killed (`kill -9`), Docker doesn't start the runner's containers again, as it doesn't any other with `restart: unless-stopped`. Start the runner again. After an ordinary restart of Docker or of the machine, or a power cut, it comes back by itself, with the exception below.

Docker starts a way out only if the `end` container beside it is already running, and doesn't try again if it isn't. That may happen when someone stops that container, or if Docker, as it starts, gets to the way out first. The box then goes on without the internet, and the link's log doesn't say `has a way out`, or ends with `lost its way out`. When the runner had the internet before, [the page says that it is out](#when-the-internet-is-out). If it stays so for some minutes, start the runner again. That starts what is missing and leaves the rest as it is.

Compose also reads `POPOS_RUNNER`, the project's name (`popos-runner`), and `POPOS_RUNNER_LINK_IMAGE`, `POPOS_RUNNER_CODE_IMAGE` and `POPOS_RUNNER_DESK_IMAGE`, the images (`popos-runner-link`, `popos-runner-code` and `popos-runner-desk`).

Don't change `security_opt` to a seccomp profile that allows more than Docker's own. The check sees that there is a filter, not what it lets through. On a machine without AppArmor, the check says so and accepts the box.

## The proof

`test/runner-docker.test.ts` builds the images, starts the published Compose file and tries, from inside a box, to reach another container, the internet and the metadata address, with and without a way out, to become another user, to stop the box, and to use up its memory, processes and disk. It does the same from inside a way out, ends one in the middle of a download, swaps what is in its folder, and fills one with programs that refuse to end before the next environment. It also fills live lines that nobody reads, from a box made for it, and kills the link in the middle. It clones with git too, from a place it may not reach, past the disk and past the limit of bytes. It runs in CI on two kernels. To run it here:

```sh
RUNNER_PROOF=1 npx vitest run test/runner-docker.test.ts
```

`test/runner-desk-docker.test.ts` does it for [the desktop](#the-desktop), in CI on the same two kernels: it opens and saves a document by hand, keeps the files and brings them back, also after the link is stopped and made again, hands the screen over with a program that refuses to close, looks for anything else its user could run, opens a document with a macro, fills the memory and ends the screen in the middle. It also reads and uses the programs in words, saves with a password in LibreOffice, and holds a program still while it is read. Who may see it and take it is in `test/postgres-desks.test.ts`, and what becomes of its files in `test/postgres-desk-files.test.ts`, with the database, and the page in `test/postgres-web-desks-ui.test.ts`, in a browser.

`test/runner-proxies-docker.test.ts` puts the published link behind Caddy, with the site that [`new-client`](new-client.md) writes, and behind nginx, with the settings [above](#connect-it-to-a-server), over `https`. It sees that a [live line](#live-lines) passes each word at once and 8 MB whole, stays open for 75 seconds with nothing to say and beside others that nobody reads, and gives all that came before an end. It sees too that neither lets a visitor say where they are. It also adds a site to Caddy, has both read their settings again, kills both, and has a new line each time. What answers there is a box made for the proof, not the desktop.

## Where the code is

| File | What it does |
| --- | --- |
| `src/runner/holder.ts` | Holds any box: how it is opened, whose it is and how it ends |
| `src/runner/box.ts` | A box for code: runs what the link asks, as another user |
| `src/runner/desk/` | The desktop: its programs, the screen and the hands, and who has the turn |
| `src/runner/desk/agent.ts` | What an agent may do there, and what is looked at before |
| `src/runner/desk/reader.ts`, `tree.ts`, `sight.ts`, `look.ts` | Reads the windows, and what is said of them |
| `src/runner/desk/bus.ts`, `bus-wire.ts`, `windows.ts` | How the programs and the screen are asked |
| `src/runner/boxes.ts` | The link's side: `open`, `run`, `put`, `get`, `out`, `attach`, `pass`, `keep`, `bring`, `close` |
| `src/runner/serve.ts` | The link's side with the server |
| `src/runner/store.ts`, `keeper.ts` | The desktops' files on the runner's disk, and when they are kept |
| `src/runner/live.ts`, `live-dial.ts` | A live line, and how the link calls the server with one |
| `src/runner/way-out.ts` | The link's side of the network: asks the server, counts and sets the pace |
| `src/runner/kept.ts` | The addresses refused besides the private ones |
| `src/runner/outs.ts`, `out-protocol.ts` | How the link calls a way out, and what the two may say |
| `src/runner/out.ts`, `leading.ts` | The way out: reads the request, checks the address and connects |
| `src/runner/ender.ts`, `ending.ts` | Ends a way out, and sees that nothing of it is left |
| `src/runner/names.ts`, `head.ts` | The lookup of names, and the heads of plain `http` |
| `src/runner/door.ts` | How the link calls a box or a way out without being led to another place |
| `src/runner/protocol.ts`, `wire.ts` | What the link says to a box and to the server, and the limits |
| `src/runner/probe.ts`, `closed.ts` | What a box reaches, and whether that is acceptable |

Node runs these files as they are, with no packages and no build. From the rest of the repository they import only which addresses are of the internet (`src/shared/public-address.ts` and `net.ts`), and the images take those two.

On the server:

| File | What it does |
| --- | --- |
| `src/server/runner-door.ts` | Answers the link, at `/runner/` |
| `src/server/runner-live.ts` | Takes the link's calls with a live line, at `/runner/live` |
| `src/core/runners/` | What each runner is doing, in memory |
| `src/core/postgres/computers.ts`, `open-computer.ts` | Who may do what, and a computer open for an agent |
| `src/core/postgres/desks.ts`, `src/core/desk-control.ts` | Who may see and take a desktop, and whose turn it is |
| `src/core/postgres/desk-keeping.ts`, `desk-homes.ts`, `src/core/desk-files.ts` | On which runner a desktop's files are, which copy counts, and what is to be erased |
| `src/core/runners/desk-*.ts` | The server's end of the lines to a desktop |
| `src/server/postgres-desks.ts` | A desktop's picture and hands, as a page asks for them |
| `src/renderer/src/components/AgentDesk.tsx`, `DeskScreen.tsx` | A desktop on its agent's page, and its screen |
| `src/renderer/src/desk-page.ts` | What that page says and offers at each point, and what it asks before anything is lost |
| `src/renderer/src/desk-*.ts` | What the page sends of a mouse and a keyboard, and how it asks for pictures |
| `src/shared/agent-computer-tools.ts` | The tool the model calls, and where the files go |
| `src/shared/tool-approvals.ts`, `src/core/postgres/tool-approvals.ts` | The request for the internet, and what the person decides |
| `src/core/postgres/runner-internet.ts` | Whether the internet of a runner is out, and who hears of it |
| `src/core/postgres/computer-use.ts` | The computer of one answer: when it opens, what the model is told, when it closes |

`test/runner-way-out.test.ts` has the two sides of the network with sites of the machine itself, and `test/runner-outs.test.ts` a way out that keeps to no rule, and what ends it. `test/runner-ending.test.ts` has how it tells what is left. `test/runner-line.test.ts` has the real link and the server's door talk to each other, `test/runner-files.test.ts` keeps the files of a desktop, `test/desk-look.test.ts` and `test/desk-agent.test.ts` have what an agent is told of one and what it may do, and `test/runner-live.test.ts` has the live lines. `test/postgres-computers.test.ts` adds the database, and `test/postgres-computer-use.test.ts` an agent that answers.
