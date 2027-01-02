# The first setup

A new installation on PostgreSQL has no agent and no AI. The first time its owner opens the app, the setup covers the whole window and asks one question at a time.

1. **What the first agent does.** Support, sales, people or projects, with a name already filled in. **Continue** makes the agent with that job's instructions and role, the same ones as in [Making an agent](postgres-agents.md#making-an-agent).
2. **Who talks to it.** The answer decides which AI to connect:
   - **The team** asks for a provider's API key, which answers everyone.
   - **Just me, for now** opens the owner's subscription. The screen says before the choice that the agent won't answer the team until the owner opens the account to everyone. Who a subscription answers doesn't change here ([ADR 0012](adr/0012-assinaturas.md)).
3. **The conversation.** When the AI is connected, the setup closes and the agent's conversation opens with three questions about its job. One click sends a question.

In place of a job, **Import from a file** takes [an agents file](agent-transfer.md): the page shows everything in it, and importing it goes on to the second question. If another tab or device made the first agent meanwhile, nothing in the file comes in, and the page says so.

The screens are in `src/renderer/src/components/FirstSetup.tsx`, and the questions are in `src/shared/starter-questions.ts`. The questions also show in any empty conversation with an agent whose role is still a template's, for whoever manages agents, while an AI is connected, and for someone an invite just brought, when the agent answers them. If the AI is someone's own subscription, a question sent by anyone else gets the usual refusal.

## A team that came with the installation

Whoever makes the installation can leave an [agents file](agent-transfer.md) for its owner, with [`new-client --agents`](new-client.md#with-a-team-ready) or [`server.js agents`](server.md#a-team-for-the-owner). The first question then becomes that team: every agent, skill, channel and routine, with the instructions in full, as in any import. Nothing in it exists in the installation until the owner confirms.

- **Import** brings all of it or nothing, and goes on to the second question with the first agent of the file. As in any import, the agents are in test and reach nothing, the channels are closed, and the routines are off and the owner's. The screen says that people see an agent only after the owner releases it.
- **I don't want this team** asks first. The file is deleted and the four jobs come in its place.
- **Skip** leaves it waiting. The notice above the conversations says that a team came, on any of the owner's devices.

It comes in once. Two tabs or devices that confirm together, or a page whose answer got lost, make one team, and each goes on from there. If whoever runs the installation leaves another file while the owner reads this one, nothing comes in, and the page shows the new one.

Only the owner sees it or chooses. An administrator is refused by the server, even one who manages agents.

An owner who made an agent before seeing the team, from a template for example, gets a notice with **See the team**.

The phone apps do the same. In their first steps the team takes the place of the jobs, with everything in it and the same three choices. Once it is in, they ask who will talk to its first agent: **The team** opens the form for an API key, and **Only me, for now** opens the subscriptions. An owner who skipped it, or who already has an agent, sees the notice at the top of **Today**. When the answer gets lost, the app reads again what waits before it lets anything else be chosen. An older phone app shows only the jobs, and doesn't change the team.

When the server can't read the file any more, as after going back to an older version, the page says why. The owner can skip it, or go on without it.

### Where it waits

The file waits in the data directory, as `ready-team.txt`, which only the user that runs the server reads (`0600`). It isn't in the database, because nothing in it was accepted yet. The server deletes it once the owner chooses, and keeps the file's digest with the owner's preferences (`people.prefs.readyTeam`), in the transaction that brings the agents. A server that stopped before deleting it knows by the digest that it was used, and never offers it again.

A [backup](backup.md) doesn't take it: after a restore, or on another host, leave it again. An update and going back to the version from before don't touch it, and a version from before this one ignores it.

## Who sees it

Only the owner, and only while something is missing. The server decides from what the database holds, not from a flag the page sends (`src/shared/first-setup.ts`):

| Installation | What the owner sees |
| --- | --- |
| No agent and no AI, now or before | The setup, at the first question |
| No agent, now or before, and a team waits | The setup, at the team, even with an AI |
| The first agent was made in the setup, and no AI yet | The setup, at the second question |
| An agent or an AI that came another way | Nothing, or the notice that a team waits |
| An agent and an AI | Nothing from then on, or the notice that a team waits |

An archived or deleted agent still counts. So does an AI that someone removed, or one that only its answers show. So a finished setup doesn't open again. An installation used only for chat, with no agent and no AI until now, does open it, and its owner can skip it.

Any AI connected to the installation ends it, even another administrator's own subscription, which doesn't answer the owner.

An installation whose server has `TUCANO_OPENAI_API_KEY` already has an AI, so it shows the setup only while a team waits. After the owner imports it, the setup closes on the first agent's conversation. After they turn it down, it goes on with the four jobs.

## Leaving and coming back

**Skip** and **Connect later** open the app. Above the owner's conversations, a notice says what is missing, and **Continue** opens the setup at that point. The notice goes away when nothing is missing.

The choice is kept with the owner's preferences (`people.prefs.firstSetup`), so it holds after a reload and on another device. The step comes from the database, so a second tab or device goes on from the same place. The agent's conversation opens behind the second question, so a page that reloads while the owner signs in to an AI elsewhere comes back to it. If two of them make the first agent at the same time, the server makes one and gives both the same agent.

## Whoever was invited

Someone who joins with an invite lands in the first channel they see, with a card over it (`src/renderer/src/components/ArrivalCard.tsx`). Someone whose invite gives no channel has no card. The card says who invited them and lists the agents that answer them, up to four, each with a button that opens its conversation. The server decides which agents those are (`src/core/postgres/arrival.ts`):

- The agent is released, and this person sees it and may talk to it.
- The AI it uses answers this person. An agent on its owner's own subscription isn't listed for the rest of the team.

The monthly AI limit isn't checked here. An agent stays in the list when the month's limit is used up, and says so when asked.

When no agent answers them, the card says so and offers a conversation with whoever invited them. If that is a member, who can't connect an AI, or someone who is gone, it offers the owner instead. The list changes by itself when an agent, its AI or what people may do changes.

The card goes away for good once they write something, in any conversation, or close it. That is kept with the invite in their preferences (`people.prefs.onboarding.guest.landed`), so it holds on another device. A card already open there goes the next time the page loads or the list is read again. The owner never sees it, and neither does anyone who joined before and already wrote something.

## Methods

| Method | What it does |
| --- | --- |
| `firstSetup` | What is missing. `null` for everyone but the owner, and when nothing is missing |
| `putOffFirstSetup` | Puts it off or takes it up again. Refused for everyone but the owner |
| `createAgent` with `first: true` | Makes the first agent, or returns the one already there. Refused for everyone but the owner |
| `importAgentFile` with `first: true` | Brings the first agents from a file, or returns the agent already there, with `before: true`. Refused for everyone but the owner |
| `readyTeam` | The team that waits, with its preview or why it can't come in, and an `id` for that exact file. `null` when none waits. Refused for everyone but the owner |
| `bringReadyTeam` | Brings the team with that `id`. `null` when another page chose first. Refused for everyone but the owner |
| `refuseReadyTeam` | Deletes the team with that `id`. Refused for everyone but the owner |
| `arrival` | The agents that answer someone an invite just brought, and who invited them. `null` for everyone else |
| `endArrival` | Closes the card for good. Changes nothing for someone who has none |

This is the only introduction in PopOS. The one Tucano opens (`Intro.tsx`) never opens, and nothing offers it: its file stays as Tucano wrote it, to keep merging cleanly, and the mini-apps still use its `useDark`.
