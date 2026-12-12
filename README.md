# g2-proxmox

[![CI](https://github.com/astorrer/g2-proxmox/actions/workflows/ci.yml/badge.svg)](https://github.com/astorrer/g2-proxmox/actions/workflows/ci.yml)

Proxmox VE status on your [Even Realities G2](https://www.evenrealities.com/) glasses, served over your Tailscale network.

| Home | Node | Guest | Changes |
|---|---|---|---|
| ![Home](docs/home.png) | ![Node](docs/node.png) | ![Guest](docs/guest.png) | ![Changes](docs/changes.png) |

- **Home:** Alerts, Changes and each node, with a status cell beside each row: the top alert, the latest change, or the node's CPU, RAM and running guests
- **Node:** every VM and container with its status, CPU, RAM, and any lock (`backup`, `snapshot`, ...)
- **Guest:** status and uptime, CPU, memory, disk, network, last backup, lock, HA state and tags
- **Alerts:** nodes offline, storage at 85% or more, CPU or RAM at 90% or more, HA errors, and failed tasks in the last 24h (for example a broken backup)
- **Changes:** what changed since you last looked, including while the app was closed: guests stopping, starting or restarting, nodes going offline or coming back, backups starting and finishing, and alerts appearing or resolving

**On the glasses:** on list pages, **swipe** moves the highlight, **tap** opens the row, and **double-tap** goes back. On text pages (Guest, Alerts, Changes), swipe pages through long content and tap refreshes. Double-tap on Home exits. The system menu has **Refresh** and **Home**. Status refreshes every 15 seconds.

## How it works

```
G2 glasses ⇄ phone (Even app, runs this plugin) ──tailnet/HTTPS──► relay ──► Proxmox API (:8006)
```

The plugin is an [Even Hub](https://hub.evenrealities.com/) web app. It runs inside the Even Realities app on your phone, and the glasses act as its display. It can't call Proxmox directly:

- The Proxmox API sends no CORS headers, and Even Hub plugins are subject to CORS.
- Proxmox uses a self-signed certificate by default.
- You shouldn't ship a Proxmox token inside an app package.

So a small **relay** (`relay/`) runs on your tailnet. It holds a **read-only** Proxmox token, calls `/cluster/resources` and `/cluster/tasks`, and serves a compact `GET /v1/summary` with CORS. `tailscale serve` gives the relay a real HTTPS certificate on your `*.ts.net` name. The relay has no npm dependencies and runs on Node 23.6 or later. It is read-only: it has no endpoint that changes anything in Proxmox.

## Try it without Proxmox

```sh
# terminal 1: relay with a fake 3-node cluster
cd relay && npm run mock

# terminal 2: plugin dev server
cd plugin && npm install
VITE_RELAY_URL=http://127.0.0.1:8787 npm run dev

# terminal 3: official G2 simulator
cd plugin && npm run simulate
```

To point the simulator at a real relay instead, put `VITE_RELAY_URL` and `VITE_RELAY_TOKEN` in `plugin/.env.local` (ignored by git). Both are used only by the dev server and never end up in a packed build.

You can also open http://localhost:5173 in a browser. The page shows a text preview of the glasses screen, with Prev and Next buttons.

### Mock scenarios

The mock relay can play out situations you'd rather not create on a real cluster. Choose one at startup with `MOCK_SCENARIO=<name> npm run mock`, or switch while it runs:

```sh
curl http://127.0.0.1:8787/mock/scenario              # list scenarios and show the current one
curl -X PUT http://127.0.0.1:8787/mock/scenario/node-down
```

Then tap the glasses (or simulator) to refresh.

| Scenario | What it shows |
|---|---|
| `homelab` (default) | A pool at 91% full, a failed backup, and a backup in progress |
| `healthy` | Everything fine, no alerts |
| `node-down` | pve3 offline, and its guests and storage unknown |
| `guest-crash` | A container that won't start, plus an HA error |
| `backup-running` | Nightly backup: guests locked, CPU elevated |
| `overloaded` | CPU and RAM pegged, storage nearly full |
| `big` | A node with 24 guests and long names (tests paging and clipping) |
| `unreachable` | Proxmox not responding: the relay returns 502, and the glasses show stale data |
| `flaky` | One request in three fails (tests recovery) |
| `cycle` | Rotates through the scenarios every `MOCK_CYCLE_SEC` (default 30) |

The scenario routes exist only in mock mode. The plugin tests also render every scenario and check that every screen fits the display.

## Setup with a real Proxmox

You need two things: the **relay**, running on a machine that's always on, and the **app** on your glasses. The relay has to exist because Proxmox's API doesn't allow browser-style requests (it sends no CORS headers and rejects `OPTIONS`), and the app runs in a web view on your phone. It's also why the Proxmox token never needs to be on your phone.

### 1. Relay on the Proxmox host (one command)

On the Proxmox host, as root, with [Tailscale](https://tailscale.com/download) installed and connected:

```sh
mkdir -p /opt/g2-proxmox && curl -fsSL https://github.com/astorrer/g2-proxmox/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 -C /opt/g2-proxmox && sh /opt/g2-proxmox/relay/deploy/install.sh
```

[`install.sh`](relay/deploy/install.sh) then:

1. installs Node from the official tarball into `/opt` (checksum verified, no apt repositories), if Node 23.6+ isn't already there,
2. creates a read-only Proxmox user and API token, `g2glance@pve!glasses` with the `PVEAuditor` role,
3. generates the relay token and writes `/etc/g2-proxmox-relay.env`, readable only by root,
4. installs and starts [`g2-proxmox-relay.service`](relay/deploy/g2-proxmox-relay.service) and checks it can read Proxmox,
5. exposes the relay on your tailnet with `tailscale serve --bg 8787` (if port 443 is already served there, it tells you how to use another port instead),
6. prints the **relay URL** and **token** to enter in the app.

To see the URL and token again: `sh /opt/g2-proxmox/relay/deploy/install.sh --show`.

Re-running the script is safe: it never changes an existing config file. The relay calls the API on the same host at `https://127.0.0.1:8006`. Proxmox's certificate is issued for the host name, so certificate checks are skipped for that address only; the traffic never leaves the machine.

`tailscale serve` only answers on the machine's `*.ts.net` name, so the Proxmox web UI on port 8006 is unaffected.

#### Where to run the relay

| | Proxmox host | LXC or another machine |
|---|---|---|
| Setup | One command, above | Create a container, install Tailscale, fill in the config by hand |
| If the relay were compromised | The attacker is a sandboxed, unprivileged user on the hypervisor | The attacker is inside a container |
| Host changes | Node in `/opt`, one systemd unit, one read-only Proxmox user | None |

Running on the host is reasonable for a homelab:

- The relay listens only on `127.0.0.1`, so it's reachable only through `tailscale serve`, and only from your tailnet.
- Every request needs the relay token.
- It has no npm dependencies.
- Its Proxmox token is read-only (`PVEAuditor`).
- It runs as a throwaway unprivileged user in a tight systemd sandbox (`systemd-analyze security` rates it 1.5, "OK"). systemd reads the config file as root and passes the values in, so the service never reads the secrets file itself.

An LXC keeps the hypervisor clean, as Proxmox recommends, and limits the damage if something goes wrong.

#### On an LXC or another machine

Create the read-only token on a Proxmox node (one command per line):

```sh
pveum user add g2glance@pve --comment "G2 glasses status (read-only)"
```
```sh
pveum acl modify / --users g2glance@pve --roles PVEAuditor
```
```sh
pveum user token add g2glance@pve glasses --privsep 0
```

Then, on the Debian-based machine that will run the relay, as root, fetch the code into `/opt/g2-proxmox` as above and run `install.sh`. Off a Proxmox host, its first run creates `/etc/g2-proxmox-relay.env` from [`.env.example`](relay/.env.example) and stops. Fill in `PVE_URL`, `PVE_TOKEN_SECRET` and `RELAY_TOKEN` (generate it with `openssl rand -hex 24`), run `install.sh` again, then `tailscale serve --bg 8787`.

For TLS to Proxmox from another machine: if the node has a real certificate (for example from Let's Encrypt via the ACME tab), set `PVE_URL` to the name on that certificate. Otherwise copy `/etc/pve/pve-root-ca.pem` from a node and set `PVE_CA_FILE`. `PVE_INSECURE_TLS=1` also works, but it skips certificate verification.

To try the relay by hand instead: `cd relay && cp .env.example .env`, fill it in, and run `node --env-file=.env src/server.ts`.

#### Uninstall

```sh
tailscale serve --https=443 off
systemctl disable --now g2-proxmox-relay
rm /etc/systemd/system/g2-proxmox-relay.service /etc/g2-proxmox-relay.env /usr/local/bin/node
rm -rf /opt/g2-proxmox /opt/g2-proxmox.prev /opt/node /opt/node-v*
pveum user delete g2glance@pve    # removes the read-only user and its token
```

### 2. App

The package is the same for everyone. Its `app.json` allows any Tailscale HTTPS name (`https://*.ts.net`), and you enter your relay's URL and token on the phone. Nothing about your setup is built in.

```sh
cd plugin
npm install
npm run pack             # writes pve-status.ehpk
```

`npm run pack` builds the plugin, checks that the bundle mentions no URL outside the whitelist (Even's store review rejects builds that do), and packs it. Options:

- `--origin https://pve.example.com` adds an exact origin, if your relay isn't on a `*.ts.net` name.
- `--id com.yourname.pvestatus` sets your own package id.

Install it on your glasses using one of these:

- **Private build:** sign in at [hub.evenrealities.com](https://hub.evenrealities.com/login) (this turns on developer mode for your account), run `npx evenhub login`, then `npx evenhub create pve-status.ehpk --name "PVE Status" --tagline "Proxmox status on your glasses"`. Force-quit and reopen the Even app so its developer section appears, then install from *Me → Apps → Private builds*. Private builds are visible only to your account and start from the phone, not the glasses menu. Set the app icon with `npx evenhub update --icon assets/icon.png` (24×24, only `#F4F4F4` on transparent, in 2×2 blocks). See the [Even Hub docs](https://hub.evenrealities.com/docs/test/private-testing).
- **Dev sideload:** run `npm run dev`, then `npm run qr`, and scan the code with the Even app in developer mode. Your phone must be able to reach your computer.

Open the app on your phone once. Enter the relay URL and token that `install.sh` printed, then tap **Save**. Keep Tailscale connected on your phone; if it's off, the app shows "Network error". Android's *Always-on VPN* setting for Tailscale helps.

> Even's [networking docs](https://hub.evenrealities.com/docs/build/networking) say whitelist wildcards aren't supported, but `https://*.ts.net` works in practice. The [T3 Code G2 app](https://github.com/xrehpicx/t3-g2) uses it and is published on the store.

## Updating

The relay and the app update independently. The relay's responses carry a format version, and relay changes stay backward compatible, so either can be updated first.

**Relay**, from your workstation over SSH. Set `DEPLOY_HOST=root@your-pve` in `relay/.env` once, then:

```sh
cd relay
npm run deploy                 # deploy the committed HEAD
npm run deploy -- --status     # what's deployed, and a live check
npm run deploy -- --rollback   # back to the previous deploy
```

Only committed code is sent. The server needs nothing but SSH: the previous version is kept in `/opt/g2-proxmox.prev`, `install.sh` restarts the service, and if the new version fails its health and Proxmox checks, the previous one is restored automatically. Without SSH access, update on the server by fetching the code again (the `curl ... | tar` line above) and re-running `install.sh`.

**App**, to Even Hub as a new Private build:

```sh
cd plugin
npm run release -- patch -m "What changed"     # or minor, major, or 1.2.3
git push --follow-tags
```

`release` bumps the version in `app.json` (and `package.json`), runs the tests, builds and packs with the URL check, uploads with `evenhub upload`, then commits and tags `plugin-vX.Y.Z`. If anything fails before the upload, the version bump is undone. Then install the update on your phone from *Me → Apps → Private builds*. The phone page shows the installed version.

## Development

```sh
cd relay && npm test     # summary logic and HTTP server
cd plugin && npm test    # every reachable screen in every scenario fits; change detection
cd plugin && npm run build
```

Notes on the G2 display, found by testing in the simulator:

- The font is **proportional**, so you can't align columns by padding with spaces. Each column is a separate text container at a fixed pixel offset. See `plugin/src/render.ts`.
- A page can have at most 8 text containers. List pages use 2 for the header and one per row for the status cells. Text pages use 2 for the header and one per column.
- The firmware line height is 27px, so the 244px body fits 8 lines.
- **Native lists:** the firmware draws the highlight, and rows are 40px apart. Moving the highlight sends **no event**; only a tap does, with the row's index. So cells can't follow the highlight.
  - The firmware vertically centers a list in any spare container height. So the list container is sized to exactly its rows.
  - Lists are kept to 6 rows, with Prev/Next rows for more, so they never scroll natively and the cells stay lined up.
- **All text is the firmware font.** It's built in (Even's packages call it "evenroster") and can't be used in images. So every row's status line is a firmware text container. [`@evenrealities/pretext`](https://www.npmjs.com/package/@evenrealities/pretext) has its exact glyph widths, so values are placed at pixel stops by padding with spaces (5px each). Right-aligned numbers land within one space of their stop and never past it. See `composeLine` in `plugin/src/render.ts`.
- **Bars are images, behind the text.** The meters are drawn on a canvas and sent as image tiles, each at most 288×144 (`plugin/src/draw.ts`). Images draw on top of text by default, and their black background would hide it, so every container gets a `zOrderIndex` with images at the back.
- **The panel's brightness response is far from linear.** Grey 17 of 255 already shows at about 38% brightness, and everything above about 60% grey is full brightness. So the bars are drawn in the brightness actually wanted, then mapped through the inverse of the measured curve. The curve was measured in the simulator, so re-check it on hardware.
- A firmware text line that reaches the exact right edge of its container wraps and shows a scrollbar, so leave a few pixels of slack.
- **Firmware `textColor` 0–4** shows at about 70%, 77%, 77%, 90% and 100% brightness.
- **Simulator screenshots store brightness in the alpha channel.** View them over black, not white, or dim pixels look *brighter*.
- A rebuild resets the list highlight. So list labels avoid fast-changing values, and refreshes update the cells in place.
- Opening and closing the system menu sends `FOREGROUND_ENTER` and `FOREGROUND_EXIT`, so don't treat those as "app backgrounded".
- The firmware rejects a rebuild while the menu is closing. The plugin retries.
- Keep text in ASCII. The firmware drops glyphs it doesn't have.

## Roadmap

- [ ] Verify the layout on real G2 hardware
- [x] Per-guest detail page
- [x] Changes since you last looked
- [ ] Natural-language questions about the cluster through an LLM on the relay ("what's using CPU on pve2?"), read-only
- [ ] Power actions (start, stop, restart) using a separate scoped token, with confirmation on the glasses

## License

MIT
