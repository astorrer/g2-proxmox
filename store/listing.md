# Even Hub store listing

| Field | Value |
|---|---|
| Name | Rackglance (must match `plugin/app.json`) |
| Tagline (50 characters max) | Proxmox status on your glasses |
| Description (2000 characters max) | [`description.txt`](description.txt) |
| Category | Utilities, or the closest match |
| Tags | Proxmox, homelab, servers, monitoring, self-hosted |
| Icon (24×24) | [`../plugin/assets/icon.png`](../plugin/assets/icon.png) |
| Cover image (576×288, greyscale) | [`cover.png`](cover.png), drawn from `cover.svg` |
| Screenshots (576×288) | [`screenshots/`](screenshots), in number order |
| Privacy policy | https://github.com/astorrer/rackglance/blob/main/PRIVACY.md |
| Permissions | Network: reads status from the user's own relay |
| Third-party services | None run by the developer. The user's own Tailscale network carries the connection. |

## Release notes (first version)

See your Proxmox nodes, VMs, containers, alerts and recent changes on your glasses. Includes a demo with sample data.

## Reviewer notes

Rackglance normally reads from a relay the user installs on their own Proxmox server. To review it without one, tap on the first screen ("Tap to try a demo with sample data"). You can also start the demo on the phone page. It needs no network, and everything works from the glasses or ring: swipe to move, tap to open, double-tap to go back. A container stops after about a minute and recovers a minute later, so Alerts and Changes update while you watch. Double-tap on Home opens the system exit dialog.

The `https://*.ts.net` whitelist entry is needed because each user's relay has its own Tailscale HTTPS name. The app contacts only the address the user enters. The install command on the setup page is text for the user to copy; the app never contacts GitHub.

## Updating the images

Screenshots must come unedited from the latest simulator's API; reviewers reject cropped window captures. Serve a production build (`npm run build`, then `npx vite preview`), open it with `npx evenhub-simulator <url> --automation-port 9898`, start the demo, and save `http://127.0.0.1:9898/api/screenshot/glasses` for each screen.

Cover: `rsvg-convert store/cover.svg | magick - -colorspace Gray -strip store/cover.png` (needs the Inter Tight font).

Description: `cd plugin && npx evenhub update --description-file ../store/description.txt`.
