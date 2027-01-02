# One page for the installations of every host

[`npm run installations`](new-client.md#see-how-they-all-are) says how the installations of one host are, and [tells by email](new-client.md#be-told-by-email) when that changes. With several hosts, the panel puts them on one page: which ones are well, which one has a problem and since when, and which host has stopped giving news. It also [tells by email](#be-told-when-a-host-goes-quiet) when a host goes quiet, which a host that is off can't do.

It is a separate program, with an address of its own, and not a page of any installation. Each host tells it how it is every 5 minutes. **The panel only hears**: it has no key, address or way into any host, so whoever got into the panel would still be outside every installation.

The program comes inside the server image, so there is nothing else to build.

## What it shows

For each host, by the name you gave it: its state, the disk and when it last gave news. For each installation: its address, version, server, database, size, messages waiting for agents and the age of the newest backup. **History** has when each problem of that host began and ended, for 90 days.

| State | What it means |
| --- | --- |
| **Problem** | The host told of something wrong: a server that is down, a late backup, little room on the disk or anything else that the command calls a problem |
| **No news** | Nothing came for 20 minutes. The host may be off, without internet or no longer telling. What is below it is how it was then |
| **Not measured** | The host gave news, but couldn't look at everything. It doesn't mean that it is well |
| **Waiting for the first news** | It has a key and hasn't used it yet |
| **Well** | All of it was measured, and nothing is wrong |

An installation that a host no longer has stays on the page for 7 days as a problem, in case nobody meant to remove it. The page is in the language of each person's browser (English, Portuguese or Turkish) and refreshes by itself every minute.

## What it never gets

What leaves a host is a [fixed list](../ops/panel.ts): names and addresses of installations, versions, states, sizes, counts, ages and the lines that the command shows for each problem. There is no conversation, document, name of a person, password or key in it, and the lines lose the names of the installations' folder and of the home folder. The panel doesn't trust what comes: it keeps only the fields it knows, up to a size, and shows them as text.

## What you need

- A machine that isn't one of the hosts it watches, or it goes down with that host. A small one is enough: the program takes up to 256 MB.
- Docker with Compose, and a clone of this repository.
- The [server image](new-client.md#published-images), published or built there with `docker build -t plik-server:local .`.
- A name for it, such as `panel.example.com`, pointing to that machine, with ports 80 and 443 open.

## Turn it on

**1. Write its settings**, in a file such as `/srv/plik/panel.env`:

```sh
PLIK_PANEL_IMAGE=ghcr.io/example/plik-server:<release>@sha256:<digest>
PLIK_PANEL_URL=https://panel.example.com
PLIK_PANEL_TZ=America/Sao_Paulo
```

`PLIK_PANEL_TZ` is the time zone of the dates on the page, and UTC when left out.

**2. Start it**, from the clone:

```sh
alias panel='docker compose --env-file /srv/plik/panel.env --profile https -f deploy/panel.yaml'
panel up -d --wait --wait-timeout 90
```

`--profile https` also starts a proxy that gets the certificate and renews it. If the machine already has an HTTPS proxy, leave that part out and send `panel.example.com` to `http://127.0.0.1:7340`, with the path and the headers as they came. `PLIK_PANEL_BIND` changes that address. Never open it to other machines: it isn't encrypted.

Nobody can come in yet, and no host is heard.

## Let someone in

```sh
panel exec panel node out/main/panel.js person link "Ana Souza"
```

It prints a link. Give it to that person by a private way. They open it and choose **Enter**: it lets one browser in, once, within an hour. A preview of the link in a chat doesn't use it up. That browser stays in for 30 days. For another browser, or after that, make another link.

There is no password and no code by email on purpose. Nobody can guess a link, there is nothing to leak or to reset, and it works when the mail server is what failed. Whoever can run that command already controls the machine.

To take someone out of every browser, at once:

```sh
panel exec panel node out/main/panel.js person remove "Ana Souza"
```

Everyone who comes in sees all of it, and nobody changes anything there.

## Let a host tell it

**1. Make its key**, with the name that the page will show:

```sh
panel exec panel node out/main/panel.js server add north-host
```

It prints two lines. The panel keeps only a digest of the key, so they aren't shown again.

**2. Write them on that host**, in `<root>/_alerts/panel.env`, as the user who runs `new-client`:

```sh
mkdir -p -m 700 ~/.config/popos/installations/_alerts
(umask 077; nano ~/.config/popos/installations/_alerts/panel.env)
```

```sh
PLIK_PANEL_URL=https://panel.example.com
PLIK_PANEL_KEY=the key
```

Each run closes the folder to the other users of the host. No installation gets this file, and the [backups](backup.md) don't have it.

**3. Try it:**

```sh
npm run installations -- --panel
```

It ends with `Told the panel https://panel.example.com`, or says why not.

**4. Schedule it.** If the host already [tells by email](new-client.md#be-told-by-email), add `--panel` after `--alert`, in `ExecStart` of `popos-installations.service`. Otherwise, set up that same service and timer with `--panel` in place of `--alert`. Then:

```sh
systemctl daemon-reload
systemctl restart popos-installations.timer
```

With both, they don't get in each other's way. If the email isn't set up right, the panel is told all the same. If the panel is off or slow, the email goes as always, the command ends as it would without the panel, and `journalctl -u popos-installations` has `The panel was not told`, with why. Without `--alert`, the command ends with 1 when it couldn't tell the panel. In either case, the next run tells it again.

## Be told when a host goes quiet

A host tells its own problems by email, but one that is off, or without internet, can't. The panel does it, if you give it an address and a mail server. Without them, **No news** is only on the page.

**1. Add these lines** to `/srv/plik/panel.env`, and close the file to other users with `chmod 600`, because it now has a password:

```sh
PLIK_PANEL_ALERTS_TO=ops@example.com
TUCANO_SMTP_HOST=smtp.example.com
TUCANO_SMTP_FROM=popos@example.com
TUCANO_SMTP_USER=popos
TUCANO_SMTP_PASSWORD='the password'
```

`PLIK_PANEL_ALERTS_TO` is one address: for more people, use a group's. The others are [those of a server](server.md#signing-in-by-email), except `TUCANO_SMTP_PASSWORD_FILE`, because the container reads no file of the machine. Use an account that only sends email.

**2. Start it again and try it.** The second line sends an email that only says it is a test, or says why it didn't go:

```sh
panel up -d --wait --wait-timeout 90
panel exec panel node out/main/panel.js email test
```

If something in those lines is wrong, the panel doesn't start, and `panel logs panel` says which one, without what is in it.

What to expect:

- **When.** One email when a host has given no news for 20 minutes, by the panel's clock, and one when it is back, however long it took. The panel looks every minute. Those that stop together, or come back together, go in the same email, so it can wait up to 6 minutes for the others.
- **What is in it.** The names you gave to the hosts, since when each one is quiet, and the panel's address. Nothing that a host told.
- **What it doesn't tell.** A problem on a host that still gives news: that email is [the host's own](new-client.md#be-told-by-email). Nor a host that gave no news yet, or that you took out.
- **If the panel was off**, or couldn't read its own files, it heard nobody, so each host has its 20 minutes again before anyone is told. What was told before isn't told again. If only the panel's internet failed, it can't know that, and tells of all of them once it is back.
- **If the panel's disk is full**, it loses what the hosts tell, and all of them seem quiet. The email then says to look at the panel's disk first.
- **If a file of the panel can't be read**, as when its owner changed, it stays where it is and the log says which one. With the record of a host, the page doesn't open and that host isn't followed until it can be read, and the others are. With `silences.json`, no email goes out until then.
- **An email that doesn't go** is tried again every 5 minutes, also when the host is back by then. If the mail server may have taken it and its answer was lost, it is tried once an hour, so the same email may come twice. Something new doesn't wait for either.

To be told no more, empty `PLIK_PANEL_ALERTS_TO` and the `TUCANO_SMTP_` lines, and start it again.

## Change or take away a key

| To | Run on the panel's machine |
| --- | --- |
| Change the key of a host | `panel exec panel node out/main/panel.js server key north-host`, and write the new one on the host |
| Take a host out, with all that the panel has of it | `panel exec panel node out/main/panel.js server remove north-host` |
| See who and what is in | `panel exec panel node out/main/panel.js list` |

Both stop the old key at once. A key only tells how its own host is: it opens no page, reads nothing, not even what it told, and can't write in the place of another host. Two hosts may have installations of the same name.

If someone got hold of a key, they could say that its host is well, or that it has installations that don't exist. Another key stops them, but what they told stays in the history. To start clean, take the host out and add it again with the same name: it gets a new key, and its history goes too.

## What it doesn't see

- **Whether a company's people reach their address.** The host asks for it from inside, so a problem with the domain or a firewall doesn't show. A monitor that opens the address from outside does see it.
- **What happens between two runs.** A server that fell and came back within 5 minutes may never show.
- **What the host didn't look at.** It is said as not measured.
- **Itself.** If the panel is down, its page doesn't open and it sends no email. Every host goes on telling its own problems.

## Keep it running

- **To move to another version**, change `PLIK_PANEL_IMAGE` and run `panel up -d --wait --wait-timeout 90` again. Update the panel before the hosts: one that gets news in a newer format refuses it, and the host says so.
- **All it has** is in the volume `plik-panel_data`, which has no key and no password in it. If it is lost, let people in again and make the keys again. The history doesn't come back.
- **Its log**, `panel logs panel`, says who came in, what was wrong with a summary it refused, which emails went and why one didn't, without a key, a link, a password or what was sent. Why anything else was refused is in the log of the host, as `The panel was not told`.
- **To turn it off**, run `panel down`. The volumes stay. On each host, take `--panel` out of the service.
