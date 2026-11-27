# g2-proxmox

Proxmox VE status on your [Even Realities G2](https://www.evenrealities.com/) glasses, served over your Tailscale network.

![Overview page in the Even Hub simulator](docs/overview.png)
![Node page in the Even Hub simulator](docs/node.png)

- **Overview:** nodes online, guests running, CPU and RAM per node, and the top alerts
- **Alerts:** nodes offline, storage at 85% or more, CPU or RAM at 90% or more, HA errors, and failed tasks in the last 24h (for example a broken backup)
- **One page per node:** every VM and container with its status, CPU, RAM, and any lock (`backup`, `snapshot`, ...)

On the glasses: **swipe** to change page, **tap** to refresh, **double-tap** to exit. Status refreshes every 15 seconds while the app is in the foreground.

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

Run the relay on any always-on machine on your tailnet. An unprivileged LXC on Proxmox is a good choice.

```sh
cd relay
cp .env.example .env    # fill in PVE_URL, PVE_TOKEN_ID, PVE_TOKEN_SECRET, RELAY_TOKEN
node --env-file=.env src/server.ts
```

Generate `RELAY_TOKEN` with `openssl rand -hex 24`. The plugin sends it as a bearer token, so a device on your tailnet that doesn't know it can't read your status.

For TLS to Proxmox, copy `/etc/pve/pve-root-ca.pem` from a node and set `PVE_CA_FILE`. `PVE_INSECURE_TLS=1` also works, but it skips certificate verification.

Expose the relay on your tailnet with HTTPS:

```sh
tailscale serve --bg 8787
# now at https://<machine>.<tailnet>.ts.net
```

To run the relay as a service, see `relay/deploy/g2-proxmox-relay.service`.

### 3. Plugin

Even Hub lets a plugin reach only the origins listed in its `app.json`, and wildcards aren't allowed. So **you build your own package with your own relay URL**:

```sh
cd plugin
npm install
npm run configure -- https://<machine>.<tailnet>.ts.net
npm run pack             # writes pve-status.ehpk
```

Install it on your glasses using one of these:

- **Dev sideload:** run `npm run dev`, then `npm run qr`, and scan the code with the Even app in developer mode. Your phone must be able to reach your computer.
- **Private build:** run `evenhub login`, `evenhub create pve-status.ehpk ...`, and then install it from *Me → Apps → Private builds*. See the [Even Hub docs](https://hub.evenrealities.com/docs/ship/packaging).

Open the app on your phone once. Enter the relay URL and `RELAY_TOKEN`, then tap **Save**. Keep Tailscale connected on your phone.

## Development

```sh
cd relay && npm test     # summary logic and HTTP server
cd plugin && npm test    # screen layout: column widths, row limits, ASCII only
cd plugin && npm run build
```

Notes on the G2 display, found by testing in the simulator:

- The font is **proportional**, so you can't align columns by padding with spaces. Each table column is a separate text container at a fixed pixel offset. See `plugin/src/render.ts`.
- A page can have at most 8 text containers. This layout uses 2 for the header and up to 6 for columns.
- Lines are about 26px apart, so the 244px body fits 8 rows. Long node lists split into extra pages.
- Keep text in ASCII. The firmware drops glyphs it doesn't have.

## Roadmap

- [ ] Verify the layout on real G2 hardware
- [ ] Per-guest detail page (disk, network, uptime)
- [ ] Natural-language questions about the cluster through an LLM on the relay ("what's using CPU on pve2?"), read-only
- [ ] Power actions (start, stop, restart) using a separate scoped token, with confirmation on the glasses

## License

MIT
