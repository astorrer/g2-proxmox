# Relay guide

Most people only need the one command in the [README](../README.md#1-install-the-relay). This page covers the details.

## What the installer does

On a Proxmox host, [`install.sh`](../relay/deploy/install.sh):

1. installs Node from the official tarball into `/opt` (checksum verified, no apt repositories), if Node 23.6+ isn't already there,
2. creates a read-only Proxmox user and API token, `rackglance@pve!glasses` with the `PVEAuditor` role,
3. generates the relay token and writes `/etc/rackglance-relay.env`, readable only by root,
4. installs and starts [`rackglance-relay.service`](../relay/deploy/rackglance-relay.service) and checks it can read Proxmox,
5. exposes the relay on your tailnet with `tailscale serve --bg 8787` (if port 443 is already served there, it tells you how to use another port instead),
6. prints the **relay URL** and **token** to enter in the app.

Re-running the script is safe: it never changes an existing config file. The relay calls the API on the same host at `https://127.0.0.1:8006`. Proxmox's certificate is issued for the host name, so certificate checks are skipped for that address only; the traffic never leaves the machine.

`tailscale serve` only answers on the machine's `*.ts.net` name, so the Proxmox web UI on port 8006 is unaffected.

## Where to run the relay

| | Proxmox host | LXC or another machine |
|---|---|---|
| Setup | One command | Create a container, install Tailscale, fill in the config by hand |
| If the relay were compromised | The attacker is a sandboxed, unprivileged user on the hypervisor | The attacker is inside a container |
| Host changes | Node in `/opt`, one systemd unit, one read-only Proxmox user | None |

Running on the host is reasonable for a homelab:

- The relay listens only on `127.0.0.1`, so it's reachable only through `tailscale serve`, and only from your tailnet.
- Every request needs the relay token.
- It has no npm dependencies.
- Its Proxmox token is read-only (`PVEAuditor`).
- It runs as a throwaway unprivileged user in a tight systemd sandbox (`systemd-analyze security` rates it 1.5, "OK"). systemd reads the config file as root and passes the values in, so the service never reads the secrets file itself.

An LXC keeps the hypervisor clean, as Proxmox recommends, and limits the damage if something goes wrong.

## On an LXC or another machine

Create the read-only token on a Proxmox node (one command per line):

```sh
pveum user add rackglance@pve --comment "G2 glasses status (read-only)"
```
```sh
pveum acl modify / --users rackglance@pve --roles PVEAuditor
```
```sh
pveum user token add rackglance@pve glasses --privsep 0
```

On the Debian-based machine that will run the relay, install what a minimal container may lack, as root:

```sh
apt-get install -y curl xz-utils ca-certificates libatomic1
```

Then, still as root, fetch the code into `/opt/rackglance` with the `curl` command from the README, which also runs `install.sh`. Off a Proxmox host, its first run creates `/etc/rackglance-relay.env` from [`.env.example`](../relay/.env.example) and stops. Fill in `PVE_URL`, `PVE_TOKEN_SECRET` and `RELAY_TOKEN` (generate it with `openssl rand -hex 24`), and run `install.sh` again. It exposes the relay with `tailscale serve` and prints the URL and token.

For TLS to Proxmox from another machine: if the node has a real certificate (for example from Let's Encrypt via the ACME tab), set `PVE_URL` to the name on that certificate. Otherwise copy `/etc/pve/pve-root-ca.pem` from a node and set `PVE_CA_FILE`. `PVE_INSECURE_TLS=1` also works, but it skips certificate verification.

To try the relay by hand instead: `cd relay && cp .env.example .env`, fill it in, and run `node --env-file=.env src/server.ts`.
