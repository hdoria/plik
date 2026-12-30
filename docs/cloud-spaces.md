# One email address, independent Plik spaces

An operator can offer one entry point at `https://plik.chat`. Each space remains a [company installation](new-client.md) with its own users, PostgreSQL, state, keys and revocation registry. No messages move. This is an opt-in sign-in service, with no self-service provisioning or billing. An independent installation needs no directory or new variables.

## What someone can do

Confirm the email address in each space first, using the existing sign-in or invitation. The portal never creates a person or matches a display name. It always shows the same code page. Only an address already confirmed on an active account receives mail. Unavailable installations may be missing from the result. Direct sign-in is still available on each company's own address.

A single match opens directly. For several, pick a space. In the browser, use the space menu to return to the picker. The picker expires after ten minutes. The normal device session at each site continues independently. Choosing another email clears the pending choice. To sign out of a company, sign out there. On a shared device, sign out of each space and clear the choice or close the private browser session.

The public desktop and phone apps recognize `https://plik.chat` and accept only HTTPS destinations immediately below that host. They store a separate account per space. Existing direct accounts stay on the device. An installation with its own hostname can still be added by its address. A different portal origin works in a browser but would have to be explicitly trusted by a separate native build.

![Plik web space picker in Portuguese with two example companies](images/pt/cloud-spaces.png)

## Enrol an installation

1. Back up the installation, check the backup and [update its image](new-client.md#move-to-another-version) before changing the domain. Keep its original installation slug. An older image ignores the settings.
2. Use a new random 32-byte secret per company, encoded as 43 base64url characters. Generate it in a private settings directory with `umask 077` and `node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' > space.key`. Keep the values out of Git, command arguments and logs. Share the secret only with that installation and the directory operator. Anyone with the secret can request admission as a member.
3. Add `PLIK_CLOUD_URL=https://plik.chat` and `PLIK_CLOUD_SECRET=<value>` to the installation's private `server.env`. Run `npm run new-client -- acme --domain acme.plik.chat` with the existing root and brand. Set up DNS, a valid HTTPS certificate and forwarding of the original Host header. During a domain change an additional proxy host may serve the same installation under its old name. Do not redirect POST bodies, tokens or query strings. A browser needs a new session on the new hostname.
4. Keep a private directory outside the installations root. Give the container user (UID 10001) read access to `spaces.json` and no other users. Put the [SMTP settings](server.md#signing-in-by-email) for the portal alone in `mail.env`, readable only by the operator running Compose. The portal needs no company database password or API key.

Example `spaces.json` with a placeholder for the secret

```json
{
  "origin": "https://plik.chat",
  "spaces": [{ "id": "acme", "name": "Acme", "secret": "<value>" }]
}
```

The id is a lower-case DNS label. The address is derived from the id and the portal origin. Both addresses use HTTPS at the root. Plain HTTP with explicit space origins is limited to local loopback tests. Names, ids and secrets are operator input. Duplicate ids, destinations or secrets stop startup.

## Run the portal

Use [the Compose file](../deploy/cloud.yaml) from the same release and a private environment file containing the following values. Use an absolute path for each directory and a pinned server image. The brand folder contains the public [brand](branding.md) files. Check the network membership with `docker network inspect`. Only the trusted HTTPS proxy should be on it before the portal joins.

```sh
PLIK_CLOUD_IMAGE=ghcr.io/example/popos-server:<release>@sha256:<digest>
PLIK_CLOUD_NETWORK=popos-proxy
PLIK_CLOUD_DIR=/srv/plik/entry
PLIK_CLOUD_BRAND=/srv/plik/brand
```

```sh
docker compose --env-file /srv/plik/entry/portal.env -f deploy/cloud.yaml config -q
docker compose --env-file /srv/plik/entry/portal.env -f deploy/cloud.yaml up -d --wait --wait-timeout 90
```

At the HTTPS proxy add a site that forwards the portal's host to `plik-entry:7337`, preserving Host, Origin and authorization headers. Overwrite X-Forwarded-For with the visitor address from the trusted proxy. Enforce HTTPS and disable caching and HTML rewriting. Keep logs free of headers, query strings and bodies. Each space needs to accept the portal's POST to `/cloud/member` and browser and native POSTs to `/cloud/enter`. No direct database connection or shared Docker network between companies is required.

```caddy
plik.chat {
    respond /readyz 404
    reverse_proxy plik-entry:7337 {
        header_up X-Forwarded-For {client_ip}
    }
}
```

Adapt TLS to the host. Validate the proxy configuration before reloading. `GET /sign-in` on the portal returns `cloud: true` and `email: true`. Check one real login with a test address, the site selector, and direct login at the old and new addresses. Server health alone does not test SMTP. To repeat the disposable PostgreSQL and Chromium proof, build and run the following with Docker, Node 24 and Playwright Chromium installed.

```sh
npm run build
POSTGRES_PROOF=1 NODE_OPTIONS=--no-experimental-sqlite npx vitest run test/cloud-*.test.ts test/postgres-cloud-*.test.ts --maxWorkers=2
```

## Boundary and recovery

The portal is a trusted sign-in authority for participating companies. It holds the submitted address and temporary membership results in memory. Each space gets a keyed address lookup. The portal rechecks membership after email proof. The space issues a random single-use 60-second ticket and rechecks the account in the transaction that creates a device. A later switch checks the current browser cookie against the same membership. Neither a permanent device key nor a company session is sent to the portal. Browser forms carry the ticket only in a POST body.

This pilot uses one portal process and one server process per space. It checks up to 32 installations and up to 10,000 active confirmed accounts per installation. Codes and choices last ten minutes each. Codes allow five attempts. All visitors use the [unknown-browser limits](adr/0013-entrada-por-e-mail.md) with a global limit of 3,000 requests per hour. The portal has no durable email queue. Restarting loses pending requests, choices and counters. Request a new code after a failure. Existing device keys live in the installations.

For rotation, replace the affected secret on both ends and recreate both services, including the portal after any file replacement. A restore intentionally leaves these settings out. Enrol the recovered installation with a fresh secret after taking the original offline. To roll back, remove the space from the portal, remove both variables from the installation and run `new-client` again with its previous domain and brand. Revert the proxy and DNS when the previous address answers. Keep both data volumes and the revocation registry. No schema change belongs to the portal.
