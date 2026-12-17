# Rackglance

[![CI](https://github.com/astorrer/rackglance/actions/workflows/ci.yml/badge.svg)](https://github.com/astorrer/rackglance/actions/workflows/ci.yml)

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

## What you need

- A Proxmox VE host where you have root
- [Tailscale](https://tailscale.com/download) on that host and on your phone
- Even Realities G2 glasses and the Even app

No Proxmox yet? Choose **Try a demo with sample data** when you first open the app.

## Setup

### 1. Install the relay

The relay is a small read-only service that passes your cluster's status to the app. On the Proxmox host, run this as root:

```sh
mkdir -p /opt/rackglance && curl -fsSL https://github.com/astorrer/rackglance/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 -C /opt/rackglance && sh /opt/rackglance/relay/deploy/install.sh
```

It finishes by printing a **relay URL** and a **token**. If Tailscale isn't set up on the host yet, it prints the steps for that first. To see them again:

```sh
sh /opt/rackglance/relay/deploy/install.sh --show
```

If you'd rather keep the relay off the Proxmox host, see [running it somewhere else](docs/relay.md#on-an-lxc-or-another-machine).

### 2. Install the app

The app isn't in the Even Hub store yet. For now, you build it and install it as a private build, which only your account can see. You need [Node](https://nodejs.org/) 23.6 or later on your computer.

1. Sign in at [hub.evenrealities.com](https://hub.evenrealities.com/login) once. This turns on developer mode for your account.
2. Build and upload the app, with a package id of your own:

   ```sh
   git clone https://github.com/astorrer/rackglance.git
   cd rackglance/plugin
   npm install
   npm run pack -- --id com.yourname.rackglance
   npx evenhub login
   npx evenhub create rackglance.ehpk --name "Rackglance" --tagline "Proxmox status on your glasses"
   ```

3. Force-quit and reopen the Even app, then install from *Me → Apps → Private builds*.

### 3. Connect them

Open Rackglance on your phone, enter the relay URL and token, and tap **Save**.

## Troubleshooting

| Problem | Try this |
|---|---|
| "Network error" or "Relay timed out" | Check that Tailscale is connected on your phone. On Android, *Always-on VPN* keeps it connected. |
| "Relay rejected the token" | Run the `--show` command above and enter the token again. |
| No *Private builds* in the Even app | Force-quit the Even app and open it again. |
| No relay URL after installing | The installer prints the Tailscale steps that are left. Follow them, or run the install command again once Tailscale is connected. |
| Tailscale's installer stops with a 401 error from `enterprise.proxmox.com` | This happens on Proxmox without a subscription. Run `apt-get install -y tailscale`, then `tailscale up`. |
| `tailscale serve` fails | [Turn on HTTPS for your tailnet](https://tailscale.com/kb/1153/enabling-https), then run the install command again. |

## Updating the relay

Run the install command from step 1 again. It keeps your settings.

## Uninstall

```sh
sh /opt/rackglance/relay/deploy/install.sh --uninstall
```

This removes the service, its settings, the read-only Proxmox user and token, and the Node copy the installer added. Tailscale stays.

## How it works

```
G2 glasses ⇄ phone (Even app, runs Rackglance) ──Tailscale/HTTPS──► relay ──► Proxmox API
```

The app can't call Proxmox directly, because the Proxmox API doesn't accept requests from web apps (it has no CORS support). The relay also keeps the Proxmox token off your phone.

- **Read-only:** the Proxmox token has the `PVEAuditor` role, and the relay has no endpoint that changes anything.
- **Private to your tailnet:** the relay listens only on the host itself, and `tailscale serve` exposes it to your tailnet. Every request needs the relay token.
- **Sandboxed:** it runs as an unprivileged user with no npm dependencies.

## More

- [Relay guide](docs/relay.md): what the installer does, running it on an LXC, certificates
- [Privacy policy](PRIVACY.md)
- [Development](docs/development.md): simulator, mock scenarios, releasing, and notes on the G2 display

## License

MIT

Rackglance is an independent project, not affiliated with Proxmox Server Solutions, Tailscale or Even Realities.
