# Branding a server

Every server shows a name, an icon and a pair of accent colors. By default they come from the product. A company can put its own on top with one folder, `BRAND_DIR`, without touching the code, the translations or the data. The decision behind this is [ADR 0003](adr/0003-marca-e-identidade.md).

A company can also have [a desktop app of its own](desktop-client.md#a-companys-own-app), with its name and icon on the computer.

Two layers, read in this order:

1. **The product**, in `config/product.json`. The name every page says when no company brand is set, the default icons, and the project it builds on.
2. **The company**, in `BRAND_DIR/brand.json` on each server. Name, colors, icon, support contact and legal documents. Fields it leaves out keep the product's value.

## What never changes with the name

The brand only touches what people read. These stay the same whatever the product or the company is called, so a rename installs over the same app and opens the same workspace, signed in, with its paired devices:

- the desktop app's id, data folder, keychain entry and link scheme (`popos://`), in `config/identity.json` ([what each one does](desktop-client.md#its-own-identity))
- the server's data folder (`TUCANO_DATA`, `~/.tucano-server`) and its `server.key`
- the session cookie (`tucano`) and the update channel
- the license and the credit to Tucano, which the About card always shows

## Renaming the product

Edit `displayName` (and `shortName`, up to 12 characters) in `config/product.json`:

```json
{
  "displayName": "Plik",
  "shortName": "Plik",
  "server": "",
  "icons": {
    "app": "build/icon.png",
    "web": "src/renderer/public/apple-touch-icon.png",
    "favicon": "src/renderer/public/favicon.png"
  },
  "basedOn": { "name": "Tucano", "license": "Apache-2.0", "url": "https://github.com/eduwxyz/tucano" },
  "publisher": { "supportUrl": "", "supportEmail": "", "privacyUrl": "", "answerHours": 0 }
}
```

`server` is the address the desktop app opens on, such as `https://popos.example.com`. Empty, the app asks for it. [Other ways to set it](desktop-client.md#the-servers-address).

`publisher` is who publishes the phone apps, for the people of a server that gives no contact of its own. Fill it in before you publish them: see [Who answers](#who-answers).

Then build again (`npm run build`). The messages that name the product take it as a value (`{product}` in `locales/en.json` and `locales/pt.json`), so no translation changes. `L()` fills `{product}` in by itself with the name the page or the server goes by; a caller may still pass its own.

A few messages keep the word Tucano on purpose, and `test/brand-messages.test.ts` lists each one with its reason: the upstream's account, cloud and Store, its feedback and usage data (written by the people who make Tucano), and names other systems show, such as the iPhone app, the GitHub App, the system's permission entries and the wiki's "(Tucano’s version)" files. A new message that names the product uses `{product}`; that test fails on one that doesn't. The phone apps have a list of their own, in [The phone apps](#the-phone-apps). A server reads the `config/product.json` that sits beside its build, which is why the Docker image ships that folder.

The packaged apps take their shown names from the same file through `config/electron-builder.product.ts`, which `package.json`'s `build.extends` loads: the macOS display name and permission prompts, and the Linux menu entry. The app's file on a Mac is `Plik.app`, from `MAC_FILE` in `config/desktop-app.ts`, where the install scripts look for it. The Windows shortcut keeps its name, since renaming it would leave the old shortcut behind on update.

The product mark is an Enter key on yellow. The square source is `config/icon.png` (512 px). `build/icon.png`, `build/icon.icns` and `build/icons/` put it on a rounded tile with Apple's margins, `build/tray.png` is the drawing alone with nothing around it, and the web's `apple-touch-icon.png` and `favicon.png` are the ones a page shows. Below 64 px the drawing fills the tile.

## A company's brand

```
BRAND_DIR/
  brand.json
  art/icon.png        square PNG, 192 to 1024 px, up to 256 KB
  legal/terms.md      plain text or Markdown, up to 64 KB, served as text
  legal/privacy.md
  legal/vendors.md
```

| Field | Rule |
|---|---|
| `name` | Required. Up to 40 characters: letters, digits, spaces and `. , & ' ( ) + ! · _ -`, and [none that is hidden](#hidden-characters-in-a-name). One that reads like an address, such as `acme.com`, isn't shown in [the desktop app's question](desktop-client.md#the-servers-name). |
| `shortName` | Up to 12 characters, same rule. Used by the web manifest. |
| `theme.light`, `theme.dark` | Each side takes `accent` with `accentText`, and `button` with `buttonText`, as `#rrggbb`. Text on the accent needs 3:1 contrast, text on a button 4.5:1. A side you leave out keeps the native colors. |
| `defaultSkin` | Optional initial look for chat. One of `plik`, `mata`, `praia`, `ipe`, `sertao`, `serra`, `cidade`, `olinda`, `papel`, `delta` or `popcode`. Without a brand directory, a new workspace starts with `plik`. A company can choose another default. Saved personal choices take precedence. |
| `defaultTheme` | Optional color mode. One of `light`, `dark` or `system`. Defaults to `system`. |
| `icon` | A path inside `art/`, ending in `.png`. |
| `support.url` | An `https` address with no user or password in it. |
| `support.email` | An e-mail address. |
| `legal.terms`, `legal.privacy`, `legal.vendors` | Paths inside `legal/`, ending in `.md` or `.txt`. |

The server checks the whole folder when it starts. An unknown field, a color that isn't `#rrggbb`, an `http:` or `javascript:` link, a file that is a symlink or resolves outside `BRAND_DIR`, an icon that isn't a square PNG or a document that isn't UTF-8 stops it, and the log lists every problem. A server never runs with half a brand.

The CSS and the HTML come from the checked values only. Nothing in `brand.json` is copied into a page as markup or as a rule.

The legal documents are the company's own text. The product doesn't write or check what they say.

Everything in `BRAND_DIR` is public: it's served before sign-in. On Docker, mount it read-only; [server.md](server.md#a-companys-brand) has the Compose lines.

### Hidden characters in a name

Unicode counts some characters as letters or accents and draws nothing for them, such as `U+3164` and `U+034F`. A name with one could come out blank, or not be what it seems, so it is refused, in `brand.json` and in the product's and a company's app's `displayName` and `shortName`. A name that was copied from somewhere can have one without anyone noticing.

Servers used to accept these names. One that has such a name doesn't start on a version with this rule, and the log says which character it is:

```
Tucano server cannot start: the brand in BRAND_DIR was refused: name has hidden characters (U+3164): write it again without them
```

Type the name again in `brand.json`, instead of copying it, and start the server. On an installation made by [`new-client`](new-client.md), `npm run update` says this before it stops anything. Correct the name, run `npm run new-client` for that installation, and then update. A [backup](backup.md#restore) with such a name is restored [with another brand](backup.md#when-the-brand-is-refused), or as it was from a checkout of a version before this rule. In that case, correct the name the same way before you update.

This also goes for variation selectors, which ask for another drawing of the character before them: `U+FE00` to `U+FE0F`, `U+E0100` to `U+E01EF`, which some Japanese names have, and the Mongolian ones, `U+180B` to `U+180D` and `U+180F`. The name without them is accepted.

### Colors, light and dark

The app keeps its light, dark and automatic themes. The brand changes the accent (badges, the focused option, Leve's main button) and the buttons on the side it sets. Where the accent is used as text (links, buttons without a fill such as **Open** and **Answer**, labels, toasts, warnings, the invite's links), the server makes a darker shade of it for the light side and a lighter one for the dark side, just enough to read at 4.5:1 on that side's surfaces. The labels beside an agent in the bar on the left, and what is over the dark plates of the store's banner and of the guided tour, get shades of their own, to read there. The label **Recommended**, beside an option, has its own. An icon, and every line that says something, get a shade of their own, enough for 3:1 on the page, in Leve, in the bar on the left and over the row under the pointer, and another on the store's covers: the line that shows where the keyboard is, the one around what is chosen, the usage ring, the lines of the org chart, the ring of who is working and a page's links lit on the wiki's map. An accent that already reads stays as it is, and fills, dots and buttons always have the color as you wrote it. Tucano's Christmas decoration, which turns the accent red, never comes on in PopOS (`src/shared/holiday.ts`).

Set `"defaultSkin": "popcode", "defaultTheme": "light"` for Popcode (Boipeba) or `"defaultSkin": "delta", "defaultTheme": "light"` for Delta (flight formation) in light mode. Add these fields alongside `name` in the installation's `brand.json` after upgrading. Remove them before rolling back to a server that doesn't recognize them.

Each default applies to new and existing accounts until the person chooses that setting. Choosing System explicitly keeps following the device even if the installation defaults to Light. Changing an installation's defaults leaves saved preferences intact.

A brand's accent and button colors dress Paper. Someone who picks [another look](postgres-administration.md#your-display-preferences) sees that look's colors instead, on their own account only. The name and the icon stay the company's in every look.

The icon sits on a light plate on the pairing, no-access and invite pages, so a dark logo stays visible in the dark. The opening screen, shown while the app loads, has it on the same plate; without an `icon` in `brand.json`, it shows the keyboard character.

## Try it

From a checkout with dependencies installed, build once, then make a brand in a temporary folder:

```sh
npm run build

BRAND=$(mktemp -d)
mkdir -p "$BRAND/art" "$BRAND/legal"
cat > "$BRAND/brand.json" <<'EOF'
{
  "name": "Acme Works",
  "shortName": "Acme",
  "theme": {
    "light": { "accent": "#1f5fbf", "accentText": "#ffffff", "button": "#0b1f3a", "buttonText": "#ffffff" },
    "dark": { "accent": "#7fb2ff", "accentText": "#0b1320", "button": "#e6edf3", "buttonText": "#0b1320" }
  },
  "icon": "art/icon.png",
  "support": { "url": "https://help.acme.example/", "email": "help@acme.example" },
  "legal": { "terms": "legal/terms.md" }
}
EOF
printf '# Terms\n\nPlaceholder for the company text.\n' > "$BRAND/legal/terms.md"
# A 256 px square PNG in one color, made with Node alone.
node -e '
const z=require("zlib"),f=require("fs"),s=256;
const t=[...Array(256)].map((_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
const crc=b=>{let c=~0;for(const x of b)c=t[(c^x)&255]^(c>>>8);return(~c)>>>0};
const ch=(y,d)=>{const l=Buffer.alloc(4),r=Buffer.alloc(4),b=Buffer.concat([Buffer.from(y),d]);l.writeUInt32BE(d.length);r.writeUInt32BE(crc(b));return Buffer.concat([l,b,r])};
const h=Buffer.alloc(13);h.writeUInt32BE(s,0);h.writeUInt32BE(s,4);h[8]=8;h[9]=2;
const row=Buffer.concat([Buffer.from([0]),Buffer.alloc(s*3,0x1f)]);
f.writeFileSync(process.argv[1],Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),ch("IHDR",h),ch("IDAT",z.deflateSync(Buffer.concat(Array(s).fill(row)))),ch("IEND",Buffer.alloc(0))]))
' "$BRAND/art/icon.png"

# Set TUCANO_DATABASE_URL for a new, empty PostgreSQL database as in docs/server.md.
export BRAND_DIR="$BRAND" TUCANO_DATA="$(mktemp -d)" TUCANO_PORT=7341
export TUCANO_INSTALLATION_ID=brand-example TUCANO_REVOCATIONS="$(mktemp -d)"
node out/main/server.js owner "Example Owner"
node out/main/server.js pair   # Save the browser URL for the next step.
node out/main/server.js
```

Open the browser URL after the server starts. In another terminal, check the public files.

```sh
curl -s http://127.0.0.1:7341/brand.json
curl -s http://127.0.0.1:7341/manifest.webmanifest
```

The tab says Acme Works, and the buttons and the accent follow the colors in light and dark. Open `http://127.0.0.1:7341/?invite=x` in a private window to see the invite page with the same brand.

Stop the server and start it again with another `BRAND_DIR`, or with none, on the same `TUCANO_DATA`. The browser stays signed in, and nothing of Acme Works is left on any page. To see a refusal, set `"url": "http://help.acme.example/"` and start again: the server exits and names the field.

## What the server serves

These answer before sign-in, since an invite, a pairing page and [the desktop app](desktop-client.md#the-servers-name) need them:

| Address | What |
|---|---|
| `/brand.json` | The public brand: `name`, `shortName`, `custom`, `theme`, `icon`, `ownIcon` (the icon is the company's, not the product's), `support`, `legal`, `product`. |
| `/brand.css` | The app's CSS variables for the brand, empty for the native theme. |
| `/brand/icon.png` | The company's icon, or the product's. |
| `/brand/legal/terms`, `/privacy`, `/vendors` | The documents, as plain text in a sandbox. |
| `/manifest.webmanifest` | The web app manifest with the brand's name, icon and light accent. |

The app's own page (`/`) gets the brand's name in its title, its icon, a link to the manifest, the theme's rules and a copy of `/brand.json` that the app reads before it draws.

## The phone apps

One phone app talks to servers of different companies, so its name follows the server that is open:

- **With a server open**, the texts that name the product say the `name` from that server's `/brand.json`: the greeting that offers the first agent, the server's section in **You**, the invite message, the test notification and the e-mail about a problem. Most texts just say "your server" and need no name.
- **Before there is a server**, they say the product's `displayName`, which each app takes from `config/product.json` when it is built.

The app asks for the name each time it connects, and nothing waits for the answer. It keeps the last name of each server for when there is no network, and forgets it when the phone loses its access to that server. A name that the table above wouldn't take, an answer over 64 KB, or none in 10 seconds changes nothing: the last name stays, or the product's. A connection link that comes from outside the app is asked about with that name too, before it is used, under stricter rules: see [A connection link from outside](../mobile/README.md#a-connection-link-from-outside).

### Who answers

**Help and support**, **Privacy policy** and **Report a problem**, in **You**, and **Report**, on a message, go to the company of the server that is open. The apps take `support` and `legal.privacy` from its `/brand.json` with the name, check them as the page does, keep them for when there is no network and forget them with the name. They never use those of another server. When the server stops giving one, the next answer takes it out.

A server that gives none leaves it to whoever publishes the app, in `publisher` of `config/product.json`. It comes empty:

| Field | What it takes |
| --- | --- |
| `supportUrl` | An `https` address with no user or password in it, up to 300 characters. Write it as a browser shows it after opening it: with the last `/`, and accents as `%C3%AD`. The build says how when it isn't. |
| `supportEmail` | An e-mail address. |
| `privacyUrl` | An `https` address, as in `supportUrl`. |
| `answerHours` | Within how many hours you answer a report, up to 720. It needs `supportEmail` or `supportUrl`. With `0` the apps promise no time. |

After a change, run `npm run strings` in `mobile/android`, and build both apps again.

- **The support is one or the other.** With an `email` or a `url` of its own, a server never gets the publisher's beside it, so what is said in a company's conversations goes to nobody else. Until a server has answered the phone once, the publisher's isn't used either: the server may have its own. The promise of `answerHours` is the publisher's, and shows only where the publisher answers.
- **The privacy policy is apart.** A server without one shows the publisher's, even when it gives a contact.
- **With nobody to answer**, the lines that would lead nowhere go away. **Report** is always there: the person copies it, to hand to whoever runs the server. The copy is also the way when no e-mail app opens, and where there is only a page, which opens after it. For the lines in **You**, a phone with no e-mail app opens the help page, or else shows the address to copy.

The app stores ask for a way to report what someone else wrote and for a privacy policy, so an app published with `publisher` empty depends on every server giving its own.

`mobile/contact-cases.json` has what is taken and refused. Both apps and the page are tested against it.

### Names kept on purpose

Both phone apps use Plik for the home screen and system permissions, and say **Tucano Pro** of a server that runs in the upstream's cloud. `test/mobile-brand-texts.test.ts` lists these exceptions. A new text that names Tucano fails that test, in either app, and so does any address of the upstream but two: the one that carries notices with the app closed, and the one that tells a server in its cloud. Put the name in with `BrandNames.shared.name` on the iPhone and `useBrandName()` on Android, or with `product` on a screen that comes before a server, and leave no article next to it in Portuguese.

## For developers

In React, `src/renderer/src/brand.ts` is the one place to read the brand:

- `useBrand()` gives the whole brand and redraws when it changes.
- `productName()` is the brand's name, for text outside the catalogs. Messages get it on their own: `L('ui.people.peopleInThisTucano', …)` says the brand.
- `brandStyle('light' | 'dark')` gives the brand's CSS variables for one side, for a surface drawn apart from the page's root.
- `applyBrand(brand | null)` replaces the brand on the page whole. With `null` it goes back to the product.

On the server, `src/server/brand.ts` loads the brand once. `brand.page` (a `PageBrand`) carries the name, the inline icon and the page CSS for pages the server writes itself: `pageHead(brand.page)` puts them in a `<head>` and `pageMark(brand.page)` draws the icon in the body. `invitePage`, `pairPage`, `usedPage` and `noAccessPage` take it. The page an open session turns into when its access ends (`src/server/web-shim.ts`) uses the page's colors, checks the local icon path and writes the name as text. The server passes the verified name to the separately built core for messages such as access and import errors.

`src/shared/brand.ts` holds the checks and the CSS, shared by both sides. A new brand field starts there, with a test in `test/brand.test.ts`.

## Limits

The web app, its opening and onboarding, and the server pages carry the brand. Some places still say Tucano:

- the messages kept on purpose, above
- the desktop app's menus, dialogs and tray (`src/main/`, the `main.*` messages), and its update messages
- some prompts and tool descriptions that agents read, so an agent may still call the product Tucano in a reply
- the agent Tuca and its toucan art, which belong to the product's look

Restart the server to apply brand changes. The public brand, icon, theme and manifest load before sign-in. The invitation and pairing pages use the same brand.
