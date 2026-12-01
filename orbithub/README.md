# OrbitHub

One server and web panel for a family of browser extensions. Today: **ProxyDeck** (proxy
switcher, `../proxydeck`) and **CitaMate** (`../icp-autofill`). The extensions keep no data on
disk and work only while signed in to an OrbitHub server.

OrbitHub started as a copy of `../ext-hub` (same API, same database layout); the difference
is that every server chooses which extensions it offers.

## Extensions per server (`ENABLED_EXTS`)

```sh
ENABLED_EXTS=proxydeck            # a ProxyDeck-only server (e.g. a proxy customer)
ENABLED_EXTS=                     # empty = every extension OrbitHub knows
```

An extension that isn't offered is hidden everywhere: its panel pages and menu, dashboard
tiles, activity tabs, access grants, API routes (404), sign-in from that extension, and the
downloads list. Its zip isn't built on deploy. Access rows that already exist for it are kept
(hidden), so switching it back on restores them.

On a server: `sudo ./setup-server.sh --extensions proxydeck` (stored as `ENABLED_EXTS` in
`/etc/orbithub/deploy.env` and copied into the app `.env`).

Adding a new extension later: add its id to `EXTS` in `src/lib/util.js` and to the
`ext IN (...)` check in a new migration, a card in `public/js/extensions.js`, a name in
`public/js/state.js`, its routes in `src/web/routes/data.js` and its pages (with `data-ext`
on the menu links).

## What it does

- **Users and roles**: admins see and manage everyone's data, users only their own.
- **Access per extension**: an expiry date (or never) and a maximum number of devices.
- **Devices**: every install registers itself; removing one signs it out at once.
- **CitaMate**: autofill entries (personal data encrypted at rest), activity log, office
  sightings, the province/trámite/office catalog and the page selectors (site config).
- **ProxyDeck**: proxies (passwords encrypted at rest), check history (scores), logs.
- **Web panel** at `/app`: everything above, plus admin pages (users, access, settings,
  catalog and config editor, audit log).
- **Kill switches**: minimum extension version and on/off per extension.

API contract: [docs/API.md](docs/API.md).

## Run locally

```sh
npm install
npm run migrate                                   # creates data/orbithub.db, loads seeds/
# optional: echo ENABLED_EXTS=proxydeck >> .env     # ProxyDeck only
npm run cli -- create-admin admin                 # prints a generated password
npm run cli -- create-admin ali 'password-123'
npm run cli -- grant ali citamate 2026-12-31 2    # access until that date, 2 devices
npm run cli -- grant ali proxydeck never 1
npm run dev                                       # http://localhost:4000/app
```

Load the extensions unpacked; their sign-in form has a **Server address** field that
defaults to `http://localhost:4000`.

## Tests

```sh
npm test        # node:test — services, auth, HTTP API (real Express on a random port), CLI
```

## Layout

| Path | What |
|---|---|
| `src/server.js` | entry point (listen, hourly maintenance, graceful shutdown) |
| `src/web/app.js` | Express app factory: security headers, extension CORS, routes, panel pages |
| `src/web/routes/` | `auth`, `data` (bootstrap, citamate, proxydeck, devices, dashboard), `admin` |
| `src/services/` | business logic; each service gets the db and an injectable clock |
| `src/services/auth.js` | login, refresh, device limit, expiry, version and kill-switch checks |
| `src/services/ownership.js` | who may see / change which rows |
| `src/lib/` | JWT, scrypt, AES-GCM, rate limiter, ids (UUID v7), errors |
| `src/db/migrations/` | SQL schema (add new numbered files; keep them additive) |
| `seeds/` | CitaMate catalog and site config loaded on first start |
| `public/` | web panel (vanilla JS modules, strict CSP) |
| `src/cli.js` | admin command line |

## How sign-in works

| Token | Where | Lifetime |
|---|---|---|
| Access (JWT) | extension `storage.session` / panel memory | 10 min |
| Refresh (random, only its hash in the db) | extension `storage.local` / panel HttpOnly cookie `oh_rt` | 30 days ext / 7 days panel, sliding |

Every request re-reads the user, the sign-in session and (for extensions) the device, so
disabling a user, removing a device, signing out everywhere or an access expiry takes effect
on the very next call. Extension calls also check the extension is switched on and the
`X-Client` version is not below the minimum.

## Next to ext-hub on the same server

OrbitHub has its own user (`orbithub`), folders (`/opt/orbithub`, `/etc/orbithub`), PM2,
database, nginx site, certificate, cron and fail2ban jail, so it doesn't touch ext-hub. The
app listens on 127.0.0.1:4100 (ext-hub: 4000). Pick how people reach it:

```sh
# A) Subdomain (recommended): DNS A record hub.example.com -> server IP first
sudo ./setup-server.sh --domain hub.example.com --email you@example.com --extensions proxydeck

# B) No domain: same IP, its own port (ext-hub keeps http://<ip>)
sudo ./setup-server.sh --http-port 8080 --extensions proxydeck      # http://<ip>:8080
```

Setup refuses to take over a port where another site (ext-hub) already answers without a
domain, so it can't break ext-hub. A sub-path such as `http://<ip>/orbithub` is not
supported: the panel, API and extensions use paths from the root.

## Deploy (Ubuntu 22.04 / 24.04)

Scripts in [`deploy/`](deploy/), same pattern as the web-proxy-portal kit: every deploy is a
new folder under `/opt/orbithub/releases/`, `current` is switched atomically, tests run before
anything goes live, the database is backed up first, and if `/healthz` doesn't report the new
release the previous one is put back automatically.

First time, on the server:

```sh
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/RKUsamaAli/Extensions.git ~/Extensions
sudo ~/Extensions/orbithub/deploy/setup-server.sh            # no domain: http://<server ip>
# or, with a domain pointing at the server:
# sudo ~/Extensions/orbithub/deploy/setup-server.sh --domain api.example.com --email you@example.com
sudo orbithub-deploy
sudo orbithub-cli create-admin admin                          # prints the password
```

Then open `<address>/app`. The extensions, with this server set as their default address,
are at `<address>/downloads/` (rebuilt on every deploy).

| Command | What |
|---|---|
| `sudo orbithub-deploy [--ref <branch/tag/sha>]` | deploy (default: latest `main`) |
| `sudo orbithub-rollback [--list \| --to <release>] [--restore-db]` | back to an earlier release |
| `sudo orbithub-status` | release, health, process, zips, certificate, disk |
| `sudo orbithub-logs [errors\|nginx\|deploys]` | follow logs |
| `sudo orbithub-cli <command>` | admin CLI (`create-admin`, `grant`, `users`, ...) |
| `sudo orbithub-backup` | DB + `.env` archive (also daily at 03:23) |
| `sudo orbithub-restart` | after editing `/opt/orbithub/shared/.env` |
| `sudo orbithub-setup [--domain D --email E \| --ssl-only \| --nginx-only]` | re-run setup / add HTTPS later |

Settings: `/etc/orbithub/deploy.env` (deploy) and `/opt/orbithub/shared/.env` (app). Keep
`APP_SECRET` / `DATA_KEY` safe and copy `shared/backups/` off the server: encrypted data
cannot be read without them. On AWS, open TCP 80 and 443 in the instance's Security Group.
Set `ALLOWED_EXTENSION_IDS` in the app `.env` once the extensions have store ids.
