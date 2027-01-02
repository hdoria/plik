# The desktop app as a server client

The Electron app, PopOS, is a client of PopOS servers. It runs no agents, no core, no database and no workspaces on the
computer. Its window shows a connection page. A paired server's own page opens over that page, in a view with its own
session.

## What starts

`src/main/index.ts` is the whole entry. At launch it:

1. Opens the window on `popos://desktop/connect`. The page comes from `src/main/connect-page.ts`, is served by the
   app's own protocol handler with a strict Content Security Policy, and gets only `src/preload/connect.ts`.
2. Restores the paired servers from `servers.json` (`src/main/servers.ts`). The server that was on screen at the last
   quit comes back on screen. The others load off screen, so their notifications arrive.
3. Starts the tray and the menu. The app checks for updates only with an explicit `TUCANO_UPDATE_URL`
   ([A newer version](#a-newer-version)).

With `--background` the window shows without taking the focus, and a second launch with it leaves the open window as it is.

It never opens or creates `tucano.db`, `workspaces.json` or a workspace folder. It forks no utility process, starts no
phone link, writes no install file and lends the computer to no server. When the data folder still holds a
`tucano.db` from an earlier local install, the page says that the data stays where it is. Nothing reads it.

## Its own identity

`config/identity.json` holds what the system tells the app apart by, and it does not change with the product's name
([ADR 0003](adr/0003-marca-e-identidade.md)):

| | PopOS | The original Tucano |
|---|---|---|
| App id | `br.com.popcode.popos.desktop` | `dev.tucano.app` |
| Data folder (macOS: `~/Library/Application Support`, Linux: `~/.config`, Windows: `%APPDATA%`) | `PopOS` | `Tucano` |
| Keychain entry | `PopOS Safe Storage` | `Tucano Safe Storage` |
| Links the system hands over | `popos://` | `tucano://` |
| Executable (Linux, packages) | `popos`, `/opt/PopOS` | `tucano`, `/opt/Tucano` |

So both can be installed and open on the same computer. The lock that keeps one copy open goes by the data folder, so
each app has its own. A new PopOS over an older one with the same id keeps its servers. On a Mac, the keychain also ties
the entry to who signed the app: a build signed by someone else asks for permission the first time it reads it.

On a Mac, the app's file is `Plik.app` (`MAC_FILE` in `config/desktop-app.ts`), and it was `PopOS.app` before. Nothing the
app keeps goes by that name.

From the code (`npm run dev`), the data folder is `PopOS Dev`, and the app doesn't take links from the system.

### A company's own app

`POPOS_APP` makes a build the company's own app instead of PopOS. It names a folder kept outside this repository:

```
POPOS_APP/
  app.json
  icon.png    square PNG, 512 px or more (1024 is best), drawn with the margins the system expects
  tray.png    optional, the picture in the menu bar or tray, 36 px or more; without it, icon.png
  icons/      optional, for Linux: the icon in each size, named like build/icons; without it, icon.png alone
```

```json
{
  "displayName": "Acme Works",
  "shortName": "Acme",
  "server": "https://agents.acme.example",
  "appId": "com.acme.works.desktop",
  "name": "Acme Works",
  "executable": "acme-works"
}
```

Every field is required. `displayName`, `shortName` and `server` are the ones of `config/product.json`. `appId`, `name`
and `executable` are the ones of `config/identity.json`: choose them once, since an installed app loses its servers when
they change. A wrong field, an id or name of PopOS's or Tucano's, or a name Windows keeps for itself (such as `CON`) stops the
build.

```sh
POPOS_APP=~/acme-app sh scripts/release.sh --no-publish   # A signed and notarized .dmg
```

The files go to `~/Library/Caches/popos/release-<executable>`. The script never publishes them. The app is signed with
the certificate of whoever builds it, and macOS shows that name. The server keeps its own brand
([branding.md](branding.md#a-companys-brand)): this one is only what the computer shows.

The bundles and the package come from two commands (`npm run build`, then `electron-builder`), and `POPOS_APP` must be
set for both. The scripts do that. By hand, `export` it first: packaging stops when the bundles are another app's.

The app installs and opens beside PopOS, with servers and keys of its own. The links stay `popos://`, because the server
writes them and doesn't know which app a person has. On a computer with both, the system gives a link to one of them,
usually the last one opened. If the wrong app comes up with a connection link, paste the link in the right one. A
[service's sign-in](#connecting-a-service) can't be pasted: quit the other app, open the right one again and start the
sign-in over.

## Packages

The macOS, Linux and Windows installers omit the [server-side WhatsApp connector](postgres-whatsapp.md).
Release jobs skip the Go build, and Electron excludes binaries left in `build/whatsapp` by earlier tests.
The server keeps device sessions in PostgreSQL. A desktop never needs the session database login.

## Signing in

The page asks for an email, then for the 6-digit code the server sends ([ADR 0013](adr/0013-entrada-por-e-mail.md)). Someone whose
email has an invite waiting reads who invited them and as what, says their name and is in. If that invite changes before
they answer, the page shows the new one and asks again. Someone who already has a connected server skips all of it: the
last one opens.

`src/main/door.ts` keeps the state and `src/main/server-door.ts` talks to the server, with a 15-second limit and no
redirects. The page draws what they send and gives back what was typed. It never sees the key or the secret of the
request. Before asking for a code, main checks that this computer can seal the key.

If the person is disconnected, the server's page asks for the email inside the app's window. Main seals the new key it
gets there, so the next launch opens signed in.

### The server's address

Main takes the first of these that has one:

1. `desktop.json` in the data folder: `{ "server": "https://popos.example.com" }`. For whoever installs the app on a
   company's computers.
2. `POPOS_SERVER` when the app is built: `POPOS_SERVER=https://popos.example.com npm run build`.
3. `server` in the `app.json` of [a company's own app](#a-companys-own-app).
4. `server` in `config/product.json`, empty in this repository.

With none, the page asks for the address and checks that a PopOS answers there. **Use another address** is always one
click away. Only https is accepted, or http on loopback. A wrong address stops the build, and one in `desktop.json` is
ignored.

## Pairing

A pairing link is either `popos://connect?url=<origin>&code=<code>` or the browser link `https://<host>/?code=<code>`.
A `tucano://connect` link, from an older server or a phone's QR code, still works when pasted. The system hands those to
the Tucano app, never to this one.
`parsePairing` (`src/shared/servers.ts`) accepts https, or http on loopback only, and no address with a folder: the app
keeps the host alone, and the root there may be another system. The person pastes the link on the
connection page, or the system hands it over (`open-url`, or an argument on Windows and Linux).

An invite's link works too: `https://<host>/?invite=<code>` pasted, or `popos://connect?url=<origin>&invite=<code>`, which
the invite's page offers as **Open in the app**. After the same dialog, the app asks for the name on its own page. Only
then is the invite spent. When the invite was made for an address and the server sends email, the app first says where the
code goes, in part (`codeTo` in the invite's JSON), and asks for that code
([ADR 0013](adr/0013-entrada-por-e-mail.md#o-link-de-um-convite)). There is no address to type. If the server sends no email
by then (`noCode`), the app says that the invite can't be accepted right now, and to ask for another. With the link for several
people ([ADR 0020](adr/0020-link-de-convite-geral.md)) the app asks for the email and its code before the name. An app
from before either of them shows the server's answer: open the link in the browser.

1. Main shows its own dialog with the server's address, and [the name the server gives itself](#the-servers-name). Nothing is
   spent before the person confirms. A yes in the first 0.7 s of a question confirms nothing: it was a click or a key for
   something else, and the same question comes back, with a time of its own. A no counts at once. The system doesn't tell the
   app when the question is in sight, so the time runs from just before the app asks for it.
   [Only one is open at a time](#one-question-at-a-time). The button already chosen depends on who brought the link:
   - **On the connection page**, Enter in the link's field and on its button sends the link as it is let go, so a key held down
     doesn't go on to answer the dialog, which opens with **Connect** chosen. With Cmd down it acts as it goes down, because a
     Mac doesn't tell the page when it is let go.
   - **A link the system hands over** opens the dialog over whatever the person is typing, in any program. Both of its
     questions open with **Cancel** chosen.
   - **Connect with the copied link**, in the menu, shows the address only in the dialog. It opens with **Cancel** chosen too,
     and [an Enter still down since the menu](#an-enter-held-down-in-the-menu) doesn't answer it.
2. `redeemCode` (`src/main/redeem.ts`) posts the code to `<origin>/pair` and gets a device key back. A used, expired or
   rate-limited code returns `used`, and the page shows why.
3. The key is sealed with `safeStorage`. When the system's store is unavailable (or Linux's `basic_text`), nothing is
   saved and the app says so.
4. The key becomes the `tucano` cookie (`httpOnly`, `sameSite: lax`, `secure` on https) in the server's own partition
   `persist:server-<id>`. It never appears in an address or in a log.

### One question at a time

The questions before connecting to a server or forgetting one, and the notices about them, wait for each other
(`src/main/questions.ts`). With two open, the second click on the top one could go on to answer the one below, unread.

- The next one opens once the one before is answered, or failed, and its time starts then. The question before forgetting a
  server refuses a yes too soon too. The two questions of a link that the system hands over have no other in between.
- The same link, or the same server to forget, brings no second question while the first is still to be answered. Two
  different links have one each.
- Any web page can hand over link after link. What they bring, questions and notices, is at most five: the ones still to be
  answered and those of the last minute. The app lets go of the others, and says so only in its log. The links that the person
  brings don't count, nor does a notice after their yes, as of a code already used.
- In an app that quits, the ones still waiting don't open.
- **On a Mac** they open over the app's window, because one with no window stops the whole app until the answer. A window that is
  closed, hidden or minimized comes back first, or nobody would see them. The page under a question takes no click until the
  answer. The rest goes on: a call, the notifications, the menus. If the window is gone before the answer, the question comes
  back over a new one. When the app's own code closes or hides the window, Electron answers no for the person first: only
  quitting does that.
- A Mac keeps a second question over the same window unseen until the first is answered, and a second click could go on to
  answer it. So the ones about servers wait for the ones about the camera, the screen and restarting. And with a question over
  the window, a page's request for the camera or the screen gets a no, and one to restart nothing: they can be asked for again.
- **On Linux and Windows** they need no window and stay when the app's window closes. One left behind other windows still holds
  the next ones.

### An Enter held down in the menu

A menu takes an item as Enter goes down. The questions of **Connect with the copied link** and of a server in **Forget a
server** don't wait for the key, open with **Cancel** already chosen, and an Enter still down presses it by itself. On Linux
and Windows that no doesn't count (`src/main/menu-key.ts`): the question comes back once the key is let go.

- Chromium doesn't tell the app that an Enter was let go when it went down in the menu. What the app hears is the key repeating
  on a page of any of its windows, once the question is gone: within 0.2 s of the answer, it is the menu's key. An Enter
  pressed anew takes longer than that to repeat, so its no counts. On Windows the time is 0.45 s: at its slowest, a key there
  repeats each 0.4 s. Windows comes with a wait of 0.5 s before the first repeat. With the shortest one, 0.25 s, a no from an
  Enter held down that long brings the question back too.
- On Linux a button counts 0.25 s after its key goes down, so a key let go right after its first repeat answers and is then
  heard nowhere. There, the first no that a button gives in the first second of the question brings it back too. Esc counts at
  once: Linux tells it apart from the button. On Windows a key let go between its first two repeats, 0.03 s apart as it comes,
  still answers.
- From the answer until that time goes by with no repeat, the page gets none of them, or they would press whatever has the
  focus there.
- A key that is never let go ends the question 10 s after it chose the item.
- The notice that what was copied is not a link comes back too.
- A click doesn't go through any of this. Nor does a Mac, where Enter doesn't press a button that is also the one to cancel.

### The server's name

A company's server has [a brand](branding.md#a-companys-brand), and people know it by that name more than by its address.
`saidName` (`src/main/said-name.ts`) reads it from the server's public `/brand.json` before anything of the link is used. When
depends on who brought the link:

- **The person**, who pasted it on the connection page or chose **Connect with the copied link** in the menu. That is their
  go-ahead to ask the server for its name, so the dialog already has it, after the address.
- **The system.** Any web page can have it open a `popos://connect` link, so nothing goes to the address before the yes. After
  it, a server with a name gets a second dialog, with the address and the name. One without is not asked about again.

In both:

- **The name proves nothing.** Whoever runs the server chooses it. So the address stays in the question itself, and the name
  comes below it, in quotes, as what the server says. One with hidden characters, over 40 characters or that reads like an
  address isn't shown.
- **The code stays here.** The request has the address and `/brand.json`, with no code, key or cookie. Whoever runs the server
  can tell that someone pasted the link, or said yes to its address, also if they then say no to the name.
- **Nothing waits more than a second for it.** After that or 16 KB, with an error, a redirect, a server from before the brand or
  the product's own brand, it goes on as if nothing had been read. A name that comes later is dropped.

The phone apps do the same for a link from outside: see [A connection link from outside](../mobile/README.md#a-connection-link-from-outside).

## Connecting a service

A [service's sign-in page](postgres-connectors.md#connect-a-service) opens in the system's browser, where the person's
passwords are. That browser may not be signed in to the server, and this app is. The page it comes back to then has a
`popos://sign-in-return?url=<origin>&state=<state>&code=<code>` link (`src/shared/sign-in-return.ts`).

1. `parseSignInReturn` reads the link strictly. Any web page can have the system open one.
2. The app looks for a server it already has at exactly that address. Without one, it sends nothing and says so.
3. `finishSignIn` (`src/main/finish-sign-in.ts`) asks that server for `/connectors/callback` with this computer's key.
   The server takes the state once, and only from the person who started. Asked again in the next 10 minutes, it tells
   that person that the service is connected.
4. Once the server confirms, its page comes on screen with the new connector. When it refuses, or its answer settles
   nothing, the app shows a dialog and leaves the screen as it was.

The link gives access to nothing by itself. Another program that got it has no key, and the code works only with what
the server kept when the sign-in started. An app from before this link says that it isn't a connection link: update it.

## A newer version

With `TUCANO_UPDATE_URL` set, the app looks 20 seconds after it opens and every 4 hours, and downloads what it finds. A server's
page shows by itself, at the foot of the sidebar, that it is ready or that it couldn't be put in (Leve shows there only that it
is ready), and the rest in Settings, which don't open on a server on PostgreSQL yet. The connection page has no settings, so it
shows:

- While it comes down, how far it is. A screen reader hears that once, not each percentage.
- When it is ready, a button to restart. Otherwise it goes in the next time the app quits.
- When it couldn't be put in, a link to the releases page. [A company's own app](#a-companys-own-app) isn't there, so its
  page says to ask whoever gave it out.

A server's page also says to ask, in a company's own app (`src/renderer/src/components/Update.tsx`). It has no link to PopOS's
releases there, not even for what changed, because each version's page has PopOS to download. When the app only failed to
look, Settings says so, with no download, and nothing shows at the foot of the sidebar. The note there has no button to look
again, since the app does it by itself, nor one to close it: it goes when the app looks again, and comes back if the version
still doesn't go in. If that look finds no internet, it stays away until the next one. A screen reader hears it as it comes in.
Where Settings open, they say the same while they are on screen.

The page comes from the server and can't tell which app it is in, so the app says it in the state it sends
(`src/main/updates.ts`): `onReleases`, and `appName`, the name the page calls it by. The page checks that name like the others
people read (`displayNameProblem`, `src/shared/product.ts`). An app from before those fields is taken as PopOS. The page calls
it by the name of the server's product, which is PopOS unless [renamed](branding.md#renaming-the-product), and does the same
with one whose name doesn't pass.

Up to date, without internet, when it only failed to look, or without `TUCANO_UPDATE_URL`, the connection page says nothing.
The words come from `src/main/update-note.ts`. They come in without moving the focus from what is being typed.

Restarting is always asked in a dialog of the app's own, whichever page the button is on, with one question open at a time.
On the connection page and on a server's page (`src/renderer/src/components/RestartButton.tsx`), Enter asks as it is let go, so
a key held down doesn't go on to answer it.

## Isolation

- The connection page reaches main through eight calls: `servers:list` (no tokens), `connect:pair`, `connect:door`,
  `servers:open`, `servers:local`, `connect:forget`, `connect:update` (what to say of a newer version) and
  `connect:update-install` (which only asks the person). Main checks that each call comes from the window's main frame at exactly
  `popos://desktop/connect`.
- A server's page gets `src/preload/server.ts` only: notifications, whether it is the page in use (on screen, in the
  window the person is in), update state, the list of servers, moving to another server, saying how this one shows among them (`server:face`: its workspace's name and picture), and
  whether its camera is on (`server:camera`). It moves the person to another server only while it is on screen in a window that is neither hidden
  nor minimized, and brings none back. Every
  connected server's page gets the others' addresses, names and pictures. Main takes a name of up to 80 characters and
  an inline image of up to 32,000, never an image's address, tells the other pages at most four times a
  second, and keeps them in memory only. The page never gets
  the connection page's bridge. Its session grants notifications, clipboard writes, the microphone, full screen,
  the camera and the screen the person picks, and nothing else.
- The camera goes only to the page itself, loaded from the server's own address (`/`) in the window's main frame: never
  to a frame inside it, an agent's page or a file (`src/shared/server-media.ts`). Those two always open in a window of
  their own. The first time, the app asks the person in a dialog of its own, with the server's address, whether that
  server may use it. A yes is kept in `servers.json` until the person takes it back, or the server is
  forgotten or paired again. A no isn't kept: the next time the person turns the camera on, the app asks again. Until
  they click or type in that page, it is refused without asking. Only one question is open at a time. A yes in its first
  0.7 s gives nothing, as in the questions about servers (`src/main/questions.ts`): the question comes back, with a time
  of its own, if the server is still on screen and, on a Mac, no other question is over the window. If not, the page gets
  no camera, but that isn't taken for a no: it can ask again with no click before. While a
  screen they already picked is about to be shown there is none, so the camera can be asked for, from 0.7 s after they
  picked: the second click of two doesn't answer. A server that
  isn't on screen, or whose window is hidden, neither asks nor gets the camera, even one that already may. A camera
  already on stays on, also with another server on screen or the window hidden. On a Mac the system then asks for the app as a whole, for the microphone too, and a refusal there
  reaches the page as one (`src/main/server-media.ts`). The app's dialog opens with **Don't allow** chosen. The
  camera's button, before a call and in it, turns it on and off as Enter is let go (`src/renderer/src/enter-let-go.ts`),
  so a key held down doesn't refuse it before the person reads the question. The window before a call asks for
  the camera at once when it was left on, so the buttons that open it (**Call** and **Meet** at the top of a conversation,
  **Join** and **Join here** on the card of a call) act as Enter is let go too, and so does the one that comes back into a
  call. The app asks nothing for the microphone, whose button acts as Enter goes down.
- Before that yes, a page reads nothing of the camera: not its name, nor that it may be used. The same goes for whatever
  never gets it, such as an agent's page, also after the yes. The microphone is read as before.
- While a server's page has the camera on, the app says at which server: in its bar, with another server on screen or
  none, and in its tray icon, with a red dot, a line in the tip and one in the menu, also with the window hidden. The
  mark in the bar and the line in the menu go to that server. The page on screen says so itself when it fills the
  window; over one that does, the bar comes back while another server's camera is on (`src/main/cameras.ts`).
- Electron doesn't tell the app when a page is done with the camera. What the app sees by itself is whether the process in
  which Chromium has the cameras runs: without it, none is on. On Linux it ends some seconds after the last camera. On a
  Mac and on Windows it stays, to see devices come and go. So a server is marked from when it gets the camera until its
  page says that it is off (`server:camera`) or that process ends. One from before this, which says nothing, stays marked
  on a Mac and on Windows until its page is loaded again. A page that said off is marked again only when the app gives it a
  camera again. With every page saying off and that process still there after twelve seconds, the app ends it, and a few
  times more in the next minute, so a camera that a page doesn't tell of goes off. For a moment each time, a camera turned
  on may not be found. A page that goes
  back on its word as it gets one can take some twenty, and no more: out of sight, it isn't given another. With two
  servers' cameras on, the app has only the word of each page for which one went off, until the other does too. A page
  from before this holds that up, as it never says.
- **Stop allowing the camera**, in the **Spaces** menu and in the tray icon's, takes back the yes of one server. Its page is
  told, and half a second later the app ends the process that has the cameras, so this one is off whatever the page
  does. The voice goes on, and the camera is asked for again once the person clicks or types there and turns it on. With
  another server's camera on, ending that process would stop that one too. Then the page turns its own off, and one that
  hasn't said so in two seconds is closed and opened again, which stops its call for a moment. If the page lied, its
  camera ends some twelve seconds after the other server's. A camera turned on in the five seconds after may not be found,
  in any server. When the yes can't be taken out of `servers.json`, as with a full disk, the camera goes off all the same
  and the app says that the server may still use it.
- The screen goes only to the same page, and only when the person picks it, each time (`src/main/server-screen.ts`).
  The app shows the screens and windows in a window of its own, without a script (`src/main/screen-picker.ts`). The page
  gets what was picked, never the list, a window's title or its picture, and never the computer's sound. A server out of
  sight can't bring that window up, there is only one, and once they cancel it a page has to be clicked or typed in to
  bring it up again. A click or a key in the first 0.7 s after it comes up picks nothing: it was meant for something
  else. When what they picked can't be shown, the app says so, once they answered a question already over the window: about a camera asked for meanwhile or, on a Mac, about restarting. On Linux with Wayland the system's own window asks first, and the app's then shows what was picked
  there. A Mac that doesn't let the app see the screen gets a message with a way to the system's settings, and the app has to open again after it is allowed.
  The button in the call asks for the screen as Enter is let go too, so a key held down doesn't answer that message.
- What was picked doesn't go to the page itself (`src/main/screen-share.ts`). The app shows it in a window of its own
  that nobody sees, and the page gets that window, once the sign below is in sight. If the sign doesn't come in ten
  seconds, nothing is shared and the app says so. While the page takes it, or any copy of it, a small window over all
  others, another app that fills the screen included, says at which server it is shared and has a button that stops it.
  That button, the system's own, the shared window closing and the app's window closing all end every copy. So does the
  sign crashing or going out of sight, as when a Mac's app is hidden. Hiding or minimizing the app's window alone
  doesn't: it covers what the person wants to show. There is one share at a time over all servers.
- Chromium has an older way to capture the screen that brings up no choice, and Electron asks for it in the same words.
  A page that uses it is closed before it gets anything, and the log says so.
- Closing the app's window during a call turns the camera off, and the voice goes on (`src/main/camera-off.ts`). The app
  tells the pages, and half a second later ends the process in which Chromium has the camera, so it is off whatever a
  page does, and any copy it kept ends. Chromium starts that process again by itself, so the app ends it over and over:
  every 50 to 150 ms for three seconds, and then every 5 to 15 seconds, for as long as there is no window, and five
  more times in the first half second of the next one. No page was measured sending a picture later than 0.6 seconds after the app was told to close the window, which is up to 0.51 seconds after
  the window was gone (with Chromium's test camera, on a Mac and on Linux). When the window opens again the camera is still off, and a page gets it only after the
  person clicks or types there. A page opened again comes back to its call with the camera on only if the app says
  that the window didn't close since that server last got the camera. Where no page has had the camera since the app opened, nothing is ended. Because that
  process may end while a page asks which cameras there are, the app has Chromium keep no list of them.
- Closing the window with the preview of a call open turns the microphone off too: nobody is in a call yet.
- The app draws a 40 px bar over a server's page, with the server's address and the way back. On a Mac, a page whose
  workspace menu is on screen (`server:own`) fills the window, and the window's buttons go in its header. A page that doesn't send `server:face` is from an older
  server, without a way to the connection page of its own, and keeps the bar. The address is
  then in that menu, or in the rail with more than one server, drawn by the page. The bar comes
  back when the menu goes, the page doesn't load or another server's camera is on. On Windows and Linux the bar always stays.
- Lending the computer to a server (`server:lend`, `servers:node`) has no handler. A `node` flag saved by an earlier
  version stays in `servers.json` and is never used.

## Reconnecting, switching and disconnecting

- A page that fails to load, hangs for 15 seconds or gets a 5xx answer shows a reconnecting page and tries again after
  1, 2, 3, 5, 8, 13 and 20 seconds, then every 30 seconds. Waking the computer, unlocking it or focusing the app tries
  at once.
- The bar's **Servers** button (without the bar, **Connect to a server** in the page's workspace menu), the menu's
  **Servers** submenu and the tray switch between servers or go back to the
  connection page.
- With more than one server, the page's rail has them at its top, each by its workspace's picture or its initial, and
  **+** to add another. The workspace menu then lists none. The simple look (Leve) has no rail and keeps them in the
  menu, as does a page in an app from before `server:face`.
- **Forget** asks first, with **Cancel** already chosen. On the connection page Enter asks as it is let go, so a key held
  down doesn't answer it. [Nor does one held down in the menu](#an-enter-held-down-in-the-menu). The app then removes the
  server's view, clears its partition (cookies and storage) and deletes its entry. Before that it ends this computer's key
  on the server (`src/main/sign-out.ts`, [`POST /sign-out`](postgres-devices.md#signing-out-the-device-you-are-on)). When
  the server doesn't confirm that in 5 seconds, or is older than that address, the app forgets it all the same and says
  that the key may still work there, until the person disconnects this computer in the list of their devices.
- A key that came ready-made in a link (`popos://connect?url=…&token=…`) may be on other devices too: forgetting the
  server leaves it working there, and the question says so.

## Tests

- `test/desktop-packaging.test.ts` checks the release scripts and electron-builder's file filters on each target.
- `test/desktop-client-page.test.ts` runs the connection page's script against a stand-in bridge.
- `test/desktop-update-page.test.ts` runs that page in a browser with a newer version: where the keyboard stays, what is read
  aloud and a key held down. `test/app-window.test.ts` checks who may read that and ask to restart.
- `test/connect-link-enter-browser.test.ts` presses the keys on a server's link and on **Forget** in that page, in a browser.
  `test/said-name.test.ts` checks what the app then asks, and which button is already chosen.
- `test/menu-key.test.ts` chooses the two items of the menu that ask something with a key held down, a short one and a click.
- `test/restart-enter-browser.test.ts` presses the keys of the button to restart on a server's page, in a browser, and
  `test/call-switch-enter-browser.test.ts` those of a call's buttons: the camera, the screen and the microphone, and
  `test/call-open-enter-browser.test.ts` those of the buttons that open the window before a call.
- `test/update-links-ui.test.tsx` checks what a server's page says of a newer version, what it calls the app, and where it
  links to, in PopOS and in a company's own app. `test/postgres-news-ui.test.tsx` checks it in the whole page on PostgreSQL.
- `test/update-note-layout.test.tsx` measures in a browser the note at the sidebar's foot: no room with nothing to say, and a
  long name inside it.
- `test/door.test.ts` runs the way in against a stand-in server, and `test/desktop-door-page.test.ts` its page.
- `test/postgres-email-desktop.test.ts` drives the built app against the built server, PostgreSQL and a stand-in SMTP
  server: by email, by an invite's link and signing in again. It needs a screen, so CI skips it.
- `test/sign-in-return.test.ts` checks the link of a service's sign-in and what the app does with one.
- `test/postgres-connector-desktop.test.ts` connects a service from the built app, through a browser no one is signed
  in on. It needs a screen, so CI skips it.
- `test/server-media.test.ts` checks who gets the camera and the screen, when the app asks and when it turns the camera off.
  `test/postgres-calls-desktop.test.ts` has a call between the built app and a browser, over a real LiveKit, with
  Chromium's fake devices and a real window shared. It needs a screen that is on and unlocked, and a Mac has to let the
  program that runs it see the screen. CI skips it.
- `test/screen-share.test.ts` checks what ends a shared screen, and `test/screen-share-desktop.test.ts` checks in a real
  Electron that the sign stays while a page keeps any copy of it, and on a Mac over another app that fills the screen. It
  needs the same as the call above, and CI skips it. Run one at a time: that other app takes the screen from both.
- `test/desktop-client.e2e.mjs` drives the built app with Playwright against a stand-in server on `127.0.0.1`, in a
  temporary data folder, with `--use-mock-keychain` so the system's keychain is not touched. It covers start-up without
  a core, pairing and the spent code, the bar, isolation, the sealed key, reconnecting, restart, forgetting, the logs
  and the earlier local data.

```bash
npm run build
node test/desktop-client.e2e.mjs
```

GitHub builds the app and runs this test on every pull request, on one of its Windows machines
(`test/desktop-client.test.ts`), which have a screen and a keychain with nothing to install. There Electron's own installer
first brings its program, which CI leaves out, and a missing one fails the test. `npm test` skips it everywhere else, because
it opens the app's windows. By hand it needs a screen. On Linux it needs no keyring: the test lets the app seal the access
without one, which the app alone refuses.

## Measuring the desktop

Run `NODE_OPTIONS=--no-experimental-sqlite npm run build` with Node 24. On a visible desktop, run
`node scripts/bench-desktop.mjs 7` and `node scripts/bench-interactions.mjs`. To compare two builds,
append the path to a second built checkout to each command. Both builds must support server pairing.
On Linux use a disposable unlocked Secret Service keyring as in the desktop performance workflow.

Each revision pairs a temporary profile with a loopback server using sample messages. A warm-up precedes
the measurements. The benchmark measures launch, channel switches, loading older messages, mounted rows,
send time, streaming delay and frame intervals. Sends go through the HTTP and event stream bridge.
Streaming events enter the renderer directly. The server supplies fixed replies and uses no database.
Use the [opening proof](postgres-opening.md) to measure queries against PostgreSQL.

## Capturing the chat

On a visible desktop, run `npm run build` and then `node scripts/screens.mjs server-chat`. On Linux,
use a disposable, unlocked Secret Service keyring as in the [benchmark](#measuring-the-desktop).
The screenshot uses the same HTTP and event stream bridge. A temporary Electron profile pairs with
a sample server on loopback that serves fixed messages without a database.

For the former local desktop's 43 screenshot scripts, `e2e-kill-restart.mjs`, `e2e-connector-icon-paste.mjs`
and `seed-no-limit.mjs`, see `scripts/` at `b77583c7`, the last revision before the switch to a server client.
`screens-toast-skin.mjs` and `screens-steer-field-width.mjs` still run independently in Chromium.

## Limits

- No script drives the former local desktop any more. Vitest suites import `src/core` from source to exercise the core
  directly.
- The modules of the former local desktop (`workspaces.ts`, `browser.ts`, `home-link.ts`, `home-phone-net.ts`, `self-signed.ts`,
  `migrate.ts`, `omarchy.ts`, `image-bytes.ts`, `local-file.ts`, `notification-batch.ts`) and
  `src/preload/index.ts` stay as source for their tests. The entry no longer imports them.
- The old desktop no longer issues device keys. The PostgreSQL server handles phone and desktop pairing at
  `POST /pair`. The HTTPS transport tests use a fake core. The server tests check key revocation and open streams.
- Pairing again with a server already in the list replaces its key here. The earlier key stays on the server's list of
  devices until its person disconnects it.
