# The phone apps' screens, compared

Opens the list of invites in the iPhone and the Android app, as a person would, and compares what is drawn with a
reference image. It is for what the other tests can't see: a title broken in the middle of a word, a mark on top of
it, a line that is gone.

[Maestro](https://docs.maestro.dev) taps through the app and compares. It isn't part of the apps, of the root `npm`
scripts or of CI: you run it on a Mac, when a change touches this screen.

| | |
|---|---|
| `ios.yaml`, `android.yaml` | The way to the list in each app: open the link, connect, **Time**, **Pessoas** |
| `references/` | The images, one for each app and size of text. About 1 MB in all |
| `scripts/mobile-screens/run.ts` | The command |
| `test/helpers/screens-server.ts` | The server behind it: invented people and invites, on a PostgreSQL of its own |

## What it covers

Four invites: a short and a long title without a mark, and a short and a long title
with one ("Vencido", "Envio não confirmado"). Each app shows them in Portuguese, in the light theme, with normal text
and with large text (`accessibility-large` on the iPhone, a font scale of 2 on Android).

It doesn't cover two marks in one invite, the buttons under an invite, the dark theme, English or other widths. Only
simulators and emulators are compared, never a real phone.

## Run

You need Docker running, Xcode, Java 17, the Android SDK (`ANDROID_HOME`, or the one in `~/Library/Android/sdk`),
XcodeGen 2.49.1 and Maestro 2.14.0.

Take Maestro from its [release](https://github.com/mobile-dev-inc/maestro/releases/tag/cli-2.14.0), `maestro.zip`,
and compare its `shasum -a 256` with `checksums_sha256.txt` there. Neither has to be in the `PATH`: `MAESTRO` and
`XCODEGEN` say where the programs are. The command turns off Maestro's usage statistics, and nothing goes to its cloud.

Once, make the two devices (`avdmanager` is in `cmdline-tools/latest/bin` of the Android SDK, and `emulator` in
`emulator`). The references hold only for these: text drawn by another version of the system, or at
another width, is another image. The command refuses any other.

```bash
xcrun simctl create "Screens" com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max com.apple.CoreSimulator.SimRuntime.iOS-27-2
avdmanager create avd -n screens -d pixel_7 -k "system-images;android-37.0;google_apis_playstore;arm64-v8a"
```

Turn them on. The emulator's serial is `emulator-` and its port.

```bash
xcrun simctl boot <simulator id>
emulator -avd screens -port 5570 -no-window -no-snapshot -gpu swiftshader_indirect
```

Then, at the root of the repository:

```bash
npm ci --ignore-scripts && npm run build      # the server
(cd mobile/android && npm ci)
npx -y tsx@4.23.16 scripts/mobile-screens/run.ts check --ios <simulator id> --android emulator-5570
```

- `--only ios` or `--only android` looks at one app. Without it, both devices have to be given.
- It builds both apps first, so it never compares an app from before your change.
- It uses only the devices it is given. It installs the app there and clears its data. At the end it puts the size of
  text, the theme and the size of the emulator's screen back.
- If something is missing, it says what, compares nothing and exits with 1.
- When an image differs, it says how much and where Maestro left the screenshots. If the size is the same, there is
  also an image of the difference.

It takes about 3 min 30 s with the apps built before, and about 2 minutes more the first time.

## Redo the references

When the change of the screen is on purpose:

```bash
npx -y tsx@4.23.16 scripts/mobile-screens/run.ts update --ios <simulator id> --android emulator-5570
```

Look at each image before the commit: it becomes what is right. If the device or the version of its system changes,
change it in `scripts/mobile-screens/asked.ts` and here too, and redo all four.

## How small a difference it sees

Every pixel counts, except for a color that is off by less than a tenth of the way from black to white: Maestro takes
that as the same. "Caio Reis" written as "Caio Rels" changes 42 to 111 pixels, and fails in the three images that show
the name. A slightly different gray doesn't.

The same screen gave the same bytes each time on the Mac that made the references. Whether another Mac draws them the
same hasn't been tried.

## Details that aren't obvious

- The emulator's screen is made 4800 pixels tall, so that the whole list fits without a scroll. The width, which is
  what breaks a title, stays that of a Pixel 7.
- On the iPhone the invites' card is no element of its own, so the image is the visible page below the tabs. An
  `accessibilityIdentifier` on `InvitesCard` would allow a smaller one.
- With large text on the iPhone the tab bar and the big titles stop growing before the rest. How far each one goes is
  in `mobile/ios/Tucano/TextStyles.swift`.
- Whoever looks at the list is an administrator, and the invites are of administrators. Only the owner has buttons on
  those, so with normal text all four fit on one screen.
- With large text on the iPhone they don't: `ios-large.png` is the end of the page, with the last invite, the one with
  a long title and a mark. Between the top and the end, a scroll doesn't always stop at the same pixel.
- A simulator sometimes starts to draw the system's bar at the bottom edge, and then every image differs by about 0.2%.
  Restart it.

## Another screen

Add its people to `screens-server.ts`, a flow for each app here, and its name where `run.ts` looks for the flow and the
reference. What changes with the day, or by chance, has to be fixed: dates, and the ids that decide the color of a face.
