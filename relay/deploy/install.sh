#!/bin/sh
# Installs the relay as a systemd service. Run as root from the repo at
# /opt/rackglance:
#
#   sh /opt/rackglance/relay/deploy/install.sh          install or update
#   sh /opt/rackglance/relay/deploy/install.sh --show   print the phone settings again
#   sh /opt/rackglance/relay/deploy/install.sh --uninstall   remove all of it
#
# On a Proxmox host, the first run sets everything up:
#   - creates a read-only Proxmox user and API token (rackglance@pve!glasses,
#     role PVEAuditor),
#   - generates the relay token and writes /etc/rackglance-relay.env (mode 600),
#   - exposes the relay on your tailnet with `tailscale serve`, if Tailscale
#     is installed and port 443 is free,
#   - prints the relay URL and token to enter on your phone.
# On any other Debian-based machine, the first run creates the config file
# from .env.example and stops so you can fill it in.
#
# Every run:
#   - Node: if no node 23.6+ is on PATH, downloads the official tarball,
#     checks its SHA-256 against nodejs.org's SHASUMS256.txt, unpacks it to
#     /opt/node-vX and links /usr/local/bin/node. No apt repositories.
#   - Service: installs and (re)starts rackglance-relay.service.
#
#   - Tailscale: if the relay has no URL yet, exposes it or prints what's left to do.
#
# An existing config file is never changed, so re-running is safe.
set -eu

NODE_VERSION=26.13.1
REPO=/opt/rackglance
ENV_FILE=/etc/rackglance-relay.env
UNIT=/etc/systemd/system/rackglance-relay.service
PVE_USER=rackglance@pve
TOKEN_NAME=glasses

[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
[ -f "$REPO/relay/src/server.ts" ] || { echo "Expected the repo at $REPO." >&2; exit 1; }

env_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }
port() { p=$(env_value PORT); echo "${p:-8787}"; }

# The https://<name>.ts.net URL that `tailscale serve` proxies to the relay, if any.
relay_url() {
  command -v tailscale >/dev/null 2>&1 || return 0
  tailscale serve status --json 2>/dev/null | node -e '
    let cfg = {}
    try { cfg = JSON.parse(require("fs").readFileSync(0, "utf8") || "{}") } catch {}
    for (const [host, web] of Object.entries(cfg.Web ?? {})) {
      const target = web.Handlers?.["/"]?.Proxy ?? ""
      if (/^http:\/\/(127\.0\.0\.1|localhost):/.test(target) && target.endsWith(":" + process.argv[1])) {
        console.log("https://" + host.replace(/:443$/, ""))
        break
      }
    }' "$(port)" || true
}

tailscale_ready() { command -v tailscale >/dev/null 2>&1 && tailscale status >/dev/null 2>&1; }

# What's left to do before the relay has a URL.
tailscale_steps() {
  echo
  echo "To get a relay URL, run these on this machine:"
  if ! command -v tailscale >/dev/null 2>&1; then
    echo "  curl -fsSL https://tailscale.com/install.sh | sh"
    echo "    (if that stops with a 401 from enterprise.proxmox.com, run: apt-get install -y tailscale)"
  fi
  tailscale_ready || echo "  tailscale up"
  if tailscale_ready && tailscale serve status --json 2>/dev/null | grep -q '"443"'; then
    echo "  tailscale serve --bg --https=8443 $(port)    (port 443 is already in use by tailscale serve)"
  else
    echo "  tailscale serve --bg $(port)"
    echo "    (if it fails, turn on HTTPS for your tailnet: https://tailscale.com/kb/1153/enabling-https)"
  fi
  echo "  sh $REPO/relay/deploy/install.sh --show"
}

show() {
  url=$(relay_url)
  echo
  echo "Enter these in the Rackglance app on your phone:"
  echo "  Relay URL:  ${url:-(none yet: finish the Tailscale steps below)}"
  echo "  Token:      $(env_value RELAY_TOKEN)"
  [ -n "$url" ] || tailscale_steps
}

if [ "${1:-}" = "--show" ]; then
  [ -f "$ENV_FILE" ] || { echo "No $ENV_FILE yet; run without --show first." >&2; exit 1; }
  show
  exit 0
fi

# Removes only what this script set up: the relay's own `tailscale serve`
# entry, and Node only if it's the copy linked from /opt/node.
uninstall() {
  if [ -f "$ENV_FILE" ] && command -v node >/dev/null 2>&1; then
    url=$(relay_url)
    if [ -n "$url" ]; then
      https_port=$(echo "$url" | sed -n 's|^https://[^/:]*:\([0-9]*\)$|\1|p')
      tailscale serve --https="${https_port:-443}" off || true
      echo "Stopped serving $url"
    fi
  fi
  systemctl disable --now rackglance-relay 2>/dev/null || true
  rm -f "$UNIT" "$ENV_FILE"
  systemctl daemon-reload
  if command -v pveum >/dev/null 2>&1 && pveum user list --output-format json | grep -q "\"$PVE_USER\""; then
    # Deleting only the user would leave the token's entry in token.cfg.
    pveum user token remove "$PVE_USER" "$TOKEN_NAME" 2>/dev/null || true
    pveum user delete "$PVE_USER"
    echo "Removed the Proxmox user $PVE_USER"
  fi
  if [ "$(readlink /usr/local/bin/node || true)" = /opt/node/bin/node ]; then
    dir=$(readlink -f /opt/node)
    case "$dir" in /opt/node-v*) rm -rf "$dir" ;; esac
    rm -f /opt/node /usr/local/bin/node
    echo "Removed Node from /opt"
  fi
  rm -rf "$REPO" "$REPO.prev"
  echo "Rackglance is uninstalled. Tailscale was left as it is."
}

case "${1:-}" in
  "") ;;
  --uninstall) uninstall; exit 0 ;;
  *) echo "Unknown option: $1 (use --show or --uninstall)" >&2; exit 1 ;;
esac

# ---------- Node ----------

node_ok() {
  command -v node >/dev/null 2>&1 &&
    node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>23||(a===23&&b>=6)?0:1)'
}

if node_ok; then
  echo "node $(node --version) already installed"
else
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) echo "Unsupported architecture $(uname -m)" >&2; exit 1 ;;
  esac
  name="node-v$NODE_VERSION-linux-$arch"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo "Downloading $name"
  curl -fsSL -o "$tmp/$name.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/$name.tar.xz"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
  (cd "$tmp" && grep " $name.tar.xz\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf "/opt/$name"
  tar -xJf "$tmp/$name.tar.xz" -C /opt --no-same-owner
  ln -sfn "/opt/$name" /opt/node
  ln -sf /opt/node/bin/node /usr/local/bin/node
  if ! /usr/local/bin/node --version >/dev/null 2>&1; then
    # Proxmox has it; minimal Debian containers don't.
    echo "Node can't start. Run this, then run the installer again:" >&2
    echo "  apt-get install -y libatomic1" >&2
    exit 1
  fi
  echo "Installed node $(/usr/local/bin/node --version) in /opt/$name"
fi

# Earlier versions of this script kept the archive's owner (uid 1001), so a
# user with that id could have replaced a binary that root runs.
for dir in /opt/node-v*-linux-*; do
  if [ -d "$dir" ] && [ "$(readlink -f /opt/node)" = "$dir" ] && [ "$(stat -c %u "$dir")" = 1001 ]; then
    chown -R root:root "$dir"
    echo "Made root the owner of $dir"
  fi
done

# ---------- Config ----------

json_has() { # json_has <field> <value>: does stdin (a JSON array) have an entry with field == value?
  node -e '
    const rows = JSON.parse(require("fs").readFileSync(0, "utf8") || "[]")
    process.exit(rows.some(r => r[process.argv[1]] === process.argv[2]) ? 0 : 1)' "$1" "$2"
}

setup_on_pve_host() {
  echo "Proxmox host detected: creating a read-only API token"
  if ! pveum user list --output-format json | json_has userid "$PVE_USER"; then
    pveum user add "$PVE_USER" --comment "G2 glasses status (read-only)"
  fi
  pveum acl modify / --users "$PVE_USER" --roles PVEAuditor
  if pveum user token list "$PVE_USER" --output-format json | json_has tokenid "$TOKEN_NAME"; then
    # Its secret can't be read back, so replace it.
    echo "Replacing the existing token $PVE_USER!$TOKEN_NAME"
    pveum user token remove "$PVE_USER" "$TOKEN_NAME"
  fi
  secret=$(pveum user token add "$PVE_USER" "$TOKEN_NAME" --privsep 0 --comment "G2 glasses relay" --output-format json |
    node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).value)')
  relay_token=$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')
  (
    umask 077
    cat > "$ENV_FILE" <<EOF
# Written by install.sh. See relay/.env.example for every option.
HOST=127.0.0.1
PORT=8787
RELAY_TOKEN=$relay_token
# The relay calls the API on this host. Proxmox's certificate is issued for
# the host name, not 127.0.0.1, and this traffic never leaves the machine,
# so certificate checks are skipped for it.
PVE_URL=https://127.0.0.1:8006
PVE_TOKEN_ID=$PVE_USER!$TOKEN_NAME
PVE_TOKEN_SECRET=$secret
PVE_INSECURE_TLS=1
ALLOWED_ORIGINS=*
CACHE_MS=5000
EOF
  )
  echo "Wrote $ENV_FILE"
}

setup_tailscale() {
  # tailscale_steps (printed by show) covers what's missing.
  tailscale_ready || return 0
  if tailscale serve status --json 2>/dev/null | grep -q '"443"'; then
    return 0
  fi
  echo "Exposing the relay on your tailnet: tailscale serve --bg $(port)"
  timeout 60 tailscale serve --bg "$(port)" || true
}

first_run=no
if [ ! -f "$ENV_FILE" ]; then
  first_run=yes
  if command -v pveum >/dev/null 2>&1; then
    setup_on_pve_host
  else
    install -m 600 -o root -g root "$REPO/relay/.env.example" "$ENV_FILE"
    echo
    echo "Created $ENV_FILE. Fill in PVE_URL, PVE_TOKEN_SECRET and RELAY_TOKEN,"
    echo "then run this script again."
    exit 0
  fi
fi
chmod 600 "$ENV_FILE"

# ---------- Service ----------

install -m 644 "$REPO/relay/deploy/rackglance-relay.service" "$UNIT"
systemctl daemon-reload
systemctl enable rackglance-relay >/dev/null 2>&1
systemctl restart rackglance-relay

ok=no
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS -m 2 "http://127.0.0.1:$(port)/health" >/dev/null 2>&1; then ok=yes; break; fi
  sleep 1
done
if [ $ok = no ]; then
  systemctl --no-pager --lines=20 status rackglance-relay || true
  echo "The relay didn't start. See: journalctl -u rackglance-relay" >&2
  exit 1
fi
echo "Relay running on 127.0.0.1:$(port)"

# Check it can read Proxmox, not just that it's up.
status=$(curl -s -o /dev/null -w '%{http_code}' -m 15 -H "Authorization: Bearer $(env_value RELAY_TOKEN)" \
  "http://127.0.0.1:$(port)/v1/summary" || true)
if [ "$status" = 200 ]; then
  echo "Relay can read Proxmox"
else
  echo "Warning: /v1/summary returned HTTP $status. Check PVE_URL and the token in $ENV_FILE." >&2
fi

# Also when re-run before Tailscale was ready: carry on from there.
if [ -z "$(relay_url)" ]; then
  setup_tailscale
  show
elif [ $first_run = yes ]; then
  show
fi
