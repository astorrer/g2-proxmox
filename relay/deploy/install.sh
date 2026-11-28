#!/bin/sh
# Installs the relay as a systemd service on a Debian-based host: a Proxmox
# host, an LXC, or any always-on machine. Run as root from the repo checkout
# at /opt/g2-proxmox:
#
#   sh /opt/g2-proxmox/relay/deploy/install.sh
#
# What it does, and nothing else:
#   - Node: if no node 23.6+ is on PATH, downloads the official tarball,
#     checks its SHA-256 against nodejs.org's SHASUMS256.txt, unpacks it to
#     /opt/node-vX and links /usr/local/bin/node. No apt repositories.
#   - Config: creates /etc/g2-proxmox-relay.env (mode 600) from .env.example
#     if missing, then stops so you can fill it in.
#   - Service: installs and starts g2-proxmox-relay.service.
#
# Safe to re-run; it also updates the unit after a git pull.
# Uninstall: see README.
set -eu

NODE_VERSION=26.13.1
REPO=/opt/g2-proxmox
ENV_FILE=/etc/g2-proxmox-relay.env
UNIT=/etc/systemd/system/g2-proxmox-relay.service

[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
[ -f "$REPO/relay/src/server.ts" ] || { echo "Expected the repo at $REPO." >&2; exit 1; }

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
  tar -xJf "$tmp/$name.tar.xz" -C /opt
  ln -sfn "/opt/$name" /opt/node
  ln -sf /opt/node/bin/node /usr/local/bin/node
  echo "Installed node $(/usr/local/bin/node --version) in /opt/$name"
fi

if [ ! -f "$ENV_FILE" ]; then
  install -m 600 -o root -g root "$REPO/relay/.env.example" "$ENV_FILE"
  echo
  echo "Created $ENV_FILE. Fill in PVE_URL, PVE_TOKEN_SECRET and RELAY_TOKEN,"
  echo "then run this script again."
  exit 0
fi
chmod 600 "$ENV_FILE"

install -m 644 "$REPO/relay/deploy/g2-proxmox-relay.service" "$UNIT"
systemctl daemon-reload
systemctl enable g2-proxmox-relay >/dev/null 2>&1
systemctl restart g2-proxmox-relay
sleep 2
systemctl --no-pager --lines=5 status g2-proxmox-relay || true

port=$(sed -n 's/^PORT=//p' "$ENV_FILE")
echo
echo "Check it:  curl -s http://127.0.0.1:${port:-8787}/health"
echo "Expose it on your tailnet with HTTPS:  tailscale serve --bg ${port:-8787}"
