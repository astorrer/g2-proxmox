# g2-proxmox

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

### 1. Read-only API token

On a Proxmox node:

```sh
pveum user add g2glance@pve --comment "G2 glasses status (read-only)"
pveum acl modify / --users g2glance@pve --roles PVEAuditor
pveum user token add g2glance@pve glasses --privsep 0
```

Save the token secret it prints. `PVEAuditor` can read status but can't change anything.

### 2. Relay

Run the relay on any always-on machine on your tailnet: the Proxmox host itself, an LXC, or another server. See [Where to run the relay](#where-to-run-the-relay) for the trade-offs. To try it by hand:

```sh
cd relay
cp .env.example .env    # fill in PVE_URL, PVE_TOKEN_ID, PVE_TOKEN_SECRET, RELAY_TOKEN
node --env-file=.env src/server.ts
```

Generate `RELAY_TOKEN` with `openssl rand -hex 24`. The plugin sends it as a bearer token, so a device on your tailnet that doesn't know it can't read your status.

For TLS to Proxmox: if the node has a real certificate (for example from Let's Encrypt via the ACME tab), set `PVE_URL` to the name on that certificate. Otherwise copy `/etc/pve/pve-root-ca.pem` from a node and set `PVE_CA_FILE`. `PVE_INSECURE_TLS=1` also works, but it skips certificate verification.

#### Running the relay as a service

On a Debian-based machine (including the Proxmox host), as root:

```sh
git clone https://github.com/astorrer/g2-proxmox /opt/g2-proxmox
sh /opt/g2-proxmox/relay/deploy/install.sh    # first run creates /etc/g2-proxmox-relay.env
nano /etc/g2-proxmox-relay.env                # fill it in
sh /opt/g2-proxmox/relay/deploy/install.sh    # installs and starts the service
```

The script installs Node from the official tarball (checksum verified, no apt repositories) into `/opt` if Node 23.6+ isn't already there, and installs [`g2-proxmox-relay.service`](relay/deploy/g2-proxmox-relay.service). The service runs as a throwaway unprivileged user in a tight systemd sandbox (`systemd-analyze security` rates it 1.5, "OK"). systemd reads the config file as root and passes the values in, so the service never reads the secrets file itself.

Then expose the relay on your tailnet with HTTPS:

```sh
tailscale serve --bg 8787
# now at https://<machine>.<tailnet>.ts.net
```

`tailscale serve` only answers on the machine's `*.ts.net` name, so on a Proxmox host the web UI on port 8006 is unaffected. If you already serve something on that machine, use another port: `tailscale serve --bg --https=8443 8787`.

To update: `git -C /opt/g2-proxmox pull && sh /opt/g2-proxmox/relay/deploy/install.sh`.

To uninstall:

```sh
tailscale serve --https=443 off
systemctl disable --now g2-proxmox-relay
rm /etc/systemd/system/g2-proxmox-relay.service /etc/g2-proxmox-relay.env /usr/local/bin/node
rm -rf /opt/g2-proxmox /opt/node /opt/node-v*
```

#### Where to run the relay

| | Proxmox host | LXC on Proxmox |
|---|---|---|
| Setup | Tailscale is often already on the host | Create a container, install Tailscale in it |
| If the relay were compromised | The attacker is a sandboxed, unprivileged user on the hypervisor | The attacker is inside a container |
| Host changes | Node in `/opt`, one systemd unit | None |

Running on the host is reasonable for a homelab:

- The relay listens only on `127.0.0.1`, so it's reachable only through `tailscale serve`, and only from your tailnet.
- Every request needs `RELAY_TOKEN`.
- It has no npm dependencies.
- Its Proxmox token is read-only (`PVEAuditor`).
- It runs in the systemd sandbox above.

An LXC keeps the hypervisor clean, as Proxmox recommends, and limits the damage if something goes wrong.

### 3. Plugin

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

- **Private build:** run `npx evenhub login`, then `npx evenhub create pve-status.ehpk --name "PVE Status" --tagline "Proxmox status on your glasses"`, and install it from *Me → Apps → Private builds* in the Even app. Private builds are visible only to your account. For later versions, bump `version` in `app.json` and run `npx evenhub upload pve-status.ehpk -m "<changes>"`. See the [Even Hub docs](https://hub.evenrealities.com/docs/test/private-testing).
- **Dev sideload:** run `npm run dev`, then `npm run qr`, and scan the code with the Even app in developer mode. Your phone must be able to reach your computer.

Open the app on your phone once. Enter the relay URL (for example `https://pve.<tailnet>.ts.net`) and `RELAY_TOKEN`, then tap **Save**. Keep Tailscale connected on your phone.

> Even's [networking docs](https://hub.evenrealities.com/docs/build/networking) say whitelist wildcards aren't supported, but `https://*.ts.net` works in practice. The [T3 Code G2 app](https://github.com/xrehpicx/t3-g2) uses it and is published on the store.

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
