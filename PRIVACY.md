# Privacy policy: Rackglance

_Last updated: 2026-12-17_

Rackglance shows the status of your own Proxmox VE servers on your Even Realities G2 glasses. It has no accounts, analytics, ads or tracking. The developer runs no servers for it and receives no data from it.

## What the app connects to

Only the relay you install on your own Proxmox host or another machine you control, at the address you enter. The relay reads your cluster's status from the Proxmox API and passes it to the app: the names and status of nodes, virtual machines, containers and storage, their CPU, memory, disk and network use, tags, and recent task results such as failed backups. It can't change anything in Proxmox.

The connection uses HTTPS over your own [Tailscale](https://tailscale.com/privacy-policy) network. Your use of Tailscale is covered by Tailscale's privacy policy.

## Permissions

| Permission | What it is used for |
|---|---|
| **Network** | Reading your cluster's status from your own relay. The app may only contact Tailscale HTTPS addresses (`*.ts.net`). These are your own machines, not servers run by the developer. |

The app doesn't use the microphone, camera, photos or location.

## What is stored

**On your phone**, in the Even Realities app's storage:

- the relay's address and access token you entered
- the last known status of each node and guest, and up to 40 recent changes, so the app can show what changed since you last looked

To delete all of it, clear both relay fields in the app and tap **Save**. Saving a different relay address deletes the stored status and changes.

**On the machine running your relay:** the relay's settings, including its read-only Proxmox token, in a file only root can read. The relay keeps the latest status in memory for a few seconds and doesn't write it to disk. If it can't reach Proxmox, it writes the error to that machine's system log. The [uninstall steps](README.md#uninstall) remove its settings.

## Demo

The demo uses made-up data generated on your phone. It contacts nothing and saves nothing.

## Changes and contact

Changes to this policy are published on this page, and its [history](https://github.com/astorrer/rackglance/commits/main/PRIVACY.md) is public. For questions, open an issue at https://github.com/astorrer/rackglance/issues.
