# Security

Agents in Plik read what a team gives them and ask to change other systems, so the rules that hold them back matter. If you find a way around one, tell us in private.

## Report a vulnerability

Write to [hello@plik.chat](mailto:hello@plik.chat) with "Security" in the subject. Do not open a public issue. Say what an attacker could do, the steps to reproduce it and the version you tested.

If the problem is also in [Tucano](https://github.com/eduwxyz/tucano/security), the project Plik is based on, report it there too.

We most want to hear about these:

- an agent that reads or changes something it has no access to
- a change that runs without its approval, or that differs from what the card showed
- someone who reads a closed channel, a private conversation or a document they should not see
- a web page, a file or a message that makes an agent act against the person who asked
- a key, a token or a password that reaches a log, a browser or an AI model
- code in an agent's computer that escapes its container

## How Plik limits agents

- **No access by default.** For each agent and each connected system, an administrator chooses no access, read only, or read and write. A tool counts as writing unless the service or our catalog says it only reads.
- **Each change needs one approval.** The card shows the service, the tool and the exact arguments. Only the person who asked can decide, within 24 hours. For a routine, that is whoever saved it last. The server checks access again and sends the call once.
- **A connected system is read alone.** An agent that read one reads no other system, wiki or document in that answer. This limits what a hostile text in one place can send to another.
- **Channels limit what an agent uses.** It reads a document folder only when everyone who reads the channel can see that folder. It uses connected systems only while everyone there can see the agent.
- **Code runs apart.** Agents run code only if the installation has a runner, in containers without the server's keys. Their network is off until someone turns it on.
- **Secrets are encrypted.** AI keys and the sign-ins of connected systems are encrypted with `server.key`, which stays out of the database.

The server trusts what a connected service says about which tools only read. Connect services that you trust, with accounts that have only the access they need.

The details are in the guides for [connectors](docs/postgres-connectors.md), [agents](docs/postgres-agents.md) and [agent computers](docs/agent-computers.md).
