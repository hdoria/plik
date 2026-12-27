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

## Third-party

- Agent avatars: [Open Bot Avatar](https://github.com/DominikScholz/open-bot-avatar) by Dominik
  Scholz (MIT).
- [Nunito](https://github.com/googlefonts/nunito) (SIL Open Font License 1.1), in the Android app,
  from `@expo-google-fonts/nunito`.
- [Material Icons Round](https://github.com/google/material-design-icons) (Apache 2.0), in the
  Android app.
