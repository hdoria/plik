# Tucano on the phone

The phone apps talk straight to a Tucano running as a server (`docs/server.md`, a hosted Tucano
Pro, or the computer's own Tucano over home Wi-Fi), over the same protocol as its web page.
They show what an agent proposes on a server with PostgreSQL. The approvals of the older server, with
SQLite, are not on the phone: they are decided on its web page.

| Folder | What it is |
|---|---|
| [`ios/`](ios/README.md) | The iPhone app, native (SwiftUI, Swift 6), with `Core/`, the part with no screen, tested on the Mac |
| [`android/`](android/README.md) | The Android app, in React Native (Expo, TypeScript) |
| [`screens/`](screens/README.md) | The list of invites of both apps, compared with reference images. You run it on a Mac; CI doesn't |

Both have the same screens, texts and behavior: a feature lands on both. The iPhone's string
catalog (`ios/Tucano/Localizable.xcstrings`) is the source of the texts for both;
`android/scripts/generate.mjs` reads it from there, plus the few texts only Android has
(`android/strings/`).

Each app has its own tooling and builds on its own; nothing here is part of the desktop build or
of the root `npm` scripts. The `Mobile` workflow (`.github/workflows/mobile.yml`) runs their tests
and checks their types; for the iPhone's screens, with
[`ios/scripts/typecheck.sh`](ios/README.md#como-é-por-dentro), which runs the same on your Mac.

## A connection link from outside

Any web page or message can have the phone open a `popos://connect` or `tucano://connect` link, so the app asks before it uses
one. `LinkDesk`, in each app's core, holds the link from the first question on:

1. The question has the server's address. Nothing goes to that address before the yes, not even to find out if it is there.
   The address never changes while the question is open, and a yes that comes just as it opens doesn't count.
2. After it, the app reads the name that the server gives itself, from its public `/brand.json` (`SaidName`). The request has
   no code, key or cookie, and the wait shows on screen meanwhile.
3. A company's server gets a second question, with the address and the name. The name proves nothing: whoever runs the server
   chooses it. A no there uses nothing of the link, and the same link can be opened again.
4. The code is used after the last yes.

There is no second question when the server doesn't answer within a second, answers with an error, a redirect or over 16 KB,
is from before the brand, has the product's own brand, or says a name that the app won't show: one with hidden characters, over
40 characters or that reads like an address. A computer at home, whose link has a fingerprint, has no brand and isn't asked.

The second question has the same buttons in the same place as the first, so it comes at least 0.6 seconds after the first yes:
the second tap of a double tap lands on the wait. From the first yes until the link is used or let go, no other one from outside
takes its place.

A tap can also be on its way when the first question opens by itself. On Android the question ignores a tap in its first 0.6
seconds, on either button, and says so (`Confirm`). On the iPhone the question is the system's, which closes it at any tap. There,
a **Connect** within a second uses nothing, and the question comes back. The third time any **Connect** counts, and **Cancel**
always does. It is a second because the system doesn't tell the app when the question shows up, nor when it was tapped.

One more link that comes with the first question open waits, and only the last one does. It is read after the answer and, if the
first one failed, after the person closes the notice that says why:

- The same link doesn't ask again.
- Another link to the server that the phone has just connected to is let go. If the person said no, or the first code was refused,
  it is asked about, so a new link for an expired one works.
- An invite waits too. The way back from a service's sign-in doesn't: it is read at once, and the question stays open.

A link that you paste, or read with the app's own camera, connects without these questions. An invite opens its own page. The
rules for a name are also the desktop app's ([The server's name](../docs/desktop-client.md#the-servers-name)):
`said-name-cases.json` has names to show and to refuse, and the tests of the three run on it. Change a rule in all three.

## Third-party

- Agent avatars: [Open Bot Avatar](https://github.com/DominikScholz/open-bot-avatar) by Dominik
  Scholz (MIT).
- [Nunito](https://github.com/googlefonts/nunito) (SIL Open Font License 1.1), in the Android app,
  from `@expo-google-fonts/nunito`.
- [Material Icons Round](https://github.com/google/material-design-icons) (Apache 2.0), in the
  Android app.
