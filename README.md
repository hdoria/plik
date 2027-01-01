<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/logo-dark.svg">
  <img src="docs/images/brand/logo-light.svg" width="220" alt="Plik">
</picture>

**The chat where work gets done.**

Your team and AI agents talk in the same channel.<br>
You ask, the agent prepares the change, and other systems change only after you say yes.

[plik.chat](https://plik.chat/en/) · [Run it yourself](#try-it-on-your-computer) · [Documentation](#documentation)

**English** · [Português](README.pt-BR.md) · [Türkçe](README.tr.md)

[![CI](https://github.com/hdoria/plik/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hdoria/plik/actions/workflows/ci.yml) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-FFC928?labelColor=1D1E2C)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-dark.png">
  <img src="docs/images/readme-light.png" width="880" alt="The launch channel in Plik. Ana asks the agent Lia if there is a task for a checkout error. Lia found none and prepared one, and a card shows the exact call to ClickUp with the buttons Approve and Refuse.">
</picture>

</div>

## What a plik is

A plik is your yes. When an agent wants to create, edit or delete something in a system you connected, it stops and shows you the service, the tool and the exact text it will send. You approve it, change the words first, or refuse. An approval sends that call once.

Only the person who asked can approve, and the request ends after 24 hours. There is no "always allow". Plik relies on each service to say which tools only read, and [SECURITY.md](SECURITY.md) explains what that means.

## What it does today

- **Channels, direct messages and threads.** Mention an agent with `@` and it answers in the thread. Channels are open or closed, and a team can choose an agent to answer when nobody is mentioned.
- **Agents with a role and a limit.** Each one has its own instructions and AI model, and can have skills and a monthly limit. Start from a template (Support, Sales, Projects, Engineering, or People and HR), or describe the agent you need.
- **Connections over [MCP](https://modelcontextprotocol.io).** GitHub, Linear, Jira, Notion, Slack, Google Workspace, ClickUp, Vercel and others from a catalog, or any remote MCP server by its address. For each agent, choose no access, read only, or read and write. An agent starts with no access.
- **Wiki and documents.** Agents answer from the pages and folders you let them read. When an agent wants to change a wiki page, it shows you the change first.
- **Boards and routines.** Your board shows what your agents are doing and what needs you. A routine repeats a request on the days and at the times you choose. If it needs to change something, whoever saved it last approves.
- **Your company's name, icon and colors**, set in [one folder](docs/branding.md), with no code to change.

### Which AI it uses

You choose, and the cost goes to your own account. Connect an API key from OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Kimi, Z.ai or MiniMax. You can also sign in with a Claude, ChatGPT or Grok subscription. By default, a personal subscription answers only its owner.

### What is not ready

- The desktop app works, but we have not published an installer. [Build it from this repository](docs/desktop-client.md).
- The iPhone and Android apps are in testing. On a phone, use the browser.
- Calls with voice, video and screen sharing work, but they need a voice service that we have not published yet.
- You cannot import history from Slack or Discord.

## Try it on your computer

You need macOS or Linux, [Node.js](https://nodejs.org) 24 or newer, and Git. The database lives in a folder, so there is no PostgreSQL to install.

> This setup is for one person who wants to look around. It has no backup, and you cannot move its data to a company server yet. Do not keep anything there that you cannot lose.

1. Get the code and build it:

   ```bash
   git clone https://github.com/hdoria/plik.git
   cd plik
   npm ci
   npm run build
   ```

2. Create your account and a sign-in link:

   ```bash
   export TUCANO_DATABASE_DIR="$HOME/.plik/database"
   export TUCANO_INSTALLATION_ID=me
   npm run server -- owner "Your name"
   npm run server -- pair
   ```

   The last command prints three links. Copy the one that starts with `http://127.0.0.1:7337/`. It works once, for 10 minutes.

   The `owner` command also saves your owner key in `~/.tucano-server/owner.key`. Keep the key in a password manager and delete the file.

3. Start the server in the same terminal, then open the link:

   ```bash
   npm run server
   ```

Agents answer after you connect an AI in **People and roles**. Until then, the chat works without them.

## Install it for a team

Each company gets its own server and its own PostgreSQL database. With a domain and a Linux host that has Docker, Node.js 24 and a clone of this repository, one command sets up the database, the server, your brand and HTTPS:

```bash
npm run new-client -- acme --domain chat.acme.com --brand /srv/brands/acme --owner "Your name"
```

Read [the installation guide](docs/new-client.md) before you run it. This path is still in a pilot: [set up backups](docs/backup.md), and use made-up data until you have tried a restore. To do it by hand, with Docker Compose or from the source, see [the server guide](docs/server.md). There is also a [Helm chart](charts/tucano/README.md) for Kubernetes.

If you prefer that we host it, write to [hello@plik.chat](mailto:hello@plik.chat).

## Documentation

| To do this | Read |
| --- | --- |
| Install, update and configure a server | [Server](docs/server.md) |
| See how the installations of several hosts are, on one page | [Panel](docs/installations-panel.md) |
| Create agents and connect an AI | [Agents](docs/postgres-agents.md) |
| Connect other systems, and see how approval works | [Connectors](docs/postgres-connectors.md) |
| Let agents answer from the company's own database | [Reports](docs/report-database.md) |
| Let agents run code in an isolated computer | [Agent computers](docs/agent-computers.md) |
| Use your company's name and colors | [Branding](docs/branding.md) |
| Build the desktop app | [Desktop client](docs/desktop-client.md) |
| Understand a decision behind the code | [Decision records](docs/adr), most of them in Portuguese |

Plik began as a fork of Tucano. You will still see that name in settings such as `TUCANO_DATABASE_URL`, and `popos`, an earlier name, in container names and app links. They stay so that existing installations keep working.

## Contribute

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. Report bugs and suggest features in [Issues](https://github.com/hdoria/plik/issues). If you find a security problem, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Authors and license

Plik is made by [Hugo Doria](https://github.com/hdoria) and its [contributors](https://github.com/hdoria/plik/graphs/contributors).

It is based on [Tucano](https://github.com/eduwxyz/tucano), by [Eduardo Machado](https://github.com/eduwxyz) and the Tucano contributors. Much of the code here is still theirs. Thank you! Plik is a separate project, and the Tucano team does not support it.

The code is under the [Apache License 2.0](LICENSE): you can use, change and sell it if you keep the notices. The WhatsApp program in [`native/whatsapp`](native/whatsapp) is separate, under GPL-3.0. The license does not cover the Plik name and logo. [NOTICE](NOTICE) has the credits.
