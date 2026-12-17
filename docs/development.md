# Development

## Run it without Proxmox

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

You can also open http://localhost:5173 in a browser. The page mirrors the glasses screen, and you can tap its rows.

## Mock scenarios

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

The app's demo mode uses the same data, without a relay (`plugin/src/demo.ts`).

## Tests

```sh
cd relay && npm test     # summary logic and HTTP server
cd plugin && npm test    # every reachable screen in every scenario fits; change detection; setup and demo
cd plugin && npm run build
```

## Packaging

`npm run pack` in `plugin/` builds the app, checks that the bundle mentions no URL outside the whitelist (Even's store review rejects builds that do), and writes `rackglance.ehpk`. Options:

- `--origin https://pve.example.com` adds an exact origin, if your relay isn't on a `*.ts.net` name.
- `--id com.yourname.rackglance` sets your own package id.

The package is the same for everyone: `app.json` allows any Tailscale HTTPS name (`https://*.ts.net`), and each user enters their relay's URL and token on the phone.

> Even's [networking docs](https://hub.evenrealities.com/docs/build/networking) say whitelist wildcards aren't supported, but `https://*.ts.net` works in practice. The [T3 Code G2 app](https://github.com/xrehpicx/t3-g2) uses it and is published on the store.

To try a build without uploading it, run `npm run dev`, then `npm run qr`, and scan the code with the Even app in developer mode. Your phone must be able to reach your computer.

Set the store icon with `npx evenhub update --icon assets/icon.png` (24×24, only `#F4F4F4` on transparent, in 2×2 blocks). See the [Even Hub docs](https://hub.evenrealities.com/docs/test/private-testing).

## Releasing

The relay and the app update independently. The relay's responses carry a format version, and relay changes stay backward compatible, so either can be updated first.

**Relay**, from your workstation over SSH. Set `DEPLOY_HOST=root@your-pve` in `relay/.env` once, then:

```sh
cd relay
npm run deploy                 # deploy the committed HEAD
npm run deploy -- --status     # what's deployed, and a live check
npm run deploy -- --rollback   # back to the previous deploy
```

Only committed code is sent. The server needs nothing but SSH: the previous version is kept in `/opt/rackglance.prev`, `install.sh` restarts the service, and if the new version fails its health and Proxmox checks, the previous one is restored automatically. Without SSH access, run the install command from the README on the server again.

**App**, to Even Hub as a new Private build:

```sh
cd plugin
npm run release -- patch -m "What changed"     # or minor, major, or 1.2.3
git push --follow-tags
```

`release` bumps the version in `app.json` (and `package.json`), runs the tests, builds and packs with the URL check, uploads with `evenhub upload`, then commits and tags `plugin-vX.Y.Z`. If anything fails before the upload, the version bump is undone. Then install the update on your phone from *Me → Apps → Private builds*. The phone page shows the installed version.

## The G2 display

Found by testing in the simulator:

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

## Ideas

- Natural-language questions about the cluster through an LLM on the relay ("what's using CPU on pve2?"), read-only
- Power actions (start, stop, restart) using a separate scoped token, with confirmation on the glasses
