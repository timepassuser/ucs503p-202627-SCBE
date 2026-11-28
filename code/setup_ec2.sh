#!/usr/bin/env bash
set -Eeuo pipefail

CODE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
NODE_VERSION="24.13.0"
RUNTIME_DIR="${HOME}/.local/share/scbe"
NODE_DIR="${RUNTIME_DIR}/node-v${NODE_VERSION}-linux-x64"
SERVICE_USER="$(id -un)"
TEMP_DIR=""
BIND_HOST="${SCBE_BIND_HOST:-0.0.0.0}"

case "$BIND_HOST" in
  0.0.0.0|127.0.0.1) ;;
  *) echo "SCBE_BIND_HOST must be 0.0.0.0 or 127.0.0.1." >&2; exit 1 ;;
esac

cleanup() {
  if [[ -n "$TEMP_DIR" && -d "$TEMP_DIR" ]]; then
    rm -rf -- "$TEMP_DIR"
  fi
}
trap cleanup EXIT

if [[ "$(id -u)" == 0 ]]; then
  echo "Run this script as the normal EC2 login user, not root; it uses sudo when needed." >&2
  exit 1
fi
if [[ ! -f /etc/os-release ]]; then
  echo "Cannot identify the operating system; Amazon Linux 2023 is required." >&2
  exit 1
fi
. /etc/os-release
if [[ "${ID:-}" != amzn || "${VERSION_ID:-}" != 2023 || "$(uname -m)" != x86_64 ]]; then
  echo "This setup supports Amazon Linux 2023 on x86_64 EC2 instances only." >&2
  exit 1
fi
if [[ "$CODE_DIR" == *$'\n'* || "$CODE_DIR" == *'"'* || "$HOME" == *'"'* || "$CODE_DIR" == *'%'* || "$HOME" == *'%'* || "$SERVICE_USER" == *'%'* ]]; then
  echo "Paths or usernames containing newlines, quotes, or percent signs are not supported." >&2
  exit 1
fi
if ! command -v systemctl >/dev/null; then
  echo "systemd is required." >&2
  exit 1
fi

for unit in scbe-cv.service scbe-node.service; do
  if [[ -e "/etc/systemd/system/$unit" ]] && ! sudo grep -q '^# Managed by SCBE setup_ec2.sh$' "/etc/systemd/system/$unit"; then
    echo "Refusing to overwrite existing unmanaged /etc/systemd/system/$unit" >&2
    exit 1
  fi
done

echo "Installing Amazon Linux prerequisites..."
sudo dnf install -y ca-certificates curl-minimal xz python3 python3-pip glib2 libgomp libglvnd-glx

TEMP_DIR="$(mktemp -d)"
mkdir -p "$RUNTIME_DIR"

if [[ ! -x "$NODE_DIR/bin/node" ]]; then
  echo "Installing Node.js $NODE_VERSION..."
  archive="node-v${NODE_VERSION}-linux-x64.tar.xz"
  base_url="https://nodejs.org/dist/v${NODE_VERSION}"
  curl --fail --location --retry 3 "$base_url/$archive" --output "$TEMP_DIR/$archive"
  curl --fail --location --retry 3 "$base_url/SHASUMS256.txt" --output "$TEMP_DIR/SHASUMS256.txt"
  (cd "$TEMP_DIR" && grep -F "  $archive" SHASUMS256.txt | sha256sum --check --status)
  tar -xJf "$TEMP_DIR/$archive" -C "$RUNTIME_DIR"
fi
export PATH="$NODE_DIR/bin:$PATH"

echo "Installing Python 3.13 and CV requirements..."
python3 -m venv "$TEMP_DIR/bootstrap"
"$TEMP_DIR/bootstrap/bin/python" -m pip install uv
export UV_PYTHON_INSTALL_DIR="$RUNTIME_DIR/python"
export UV_CACHE_DIR="$RUNTIME_DIR/uv-cache"
"$TEMP_DIR/bootstrap/bin/uv" python install 3.13
PYTHON_313="$("$TEMP_DIR/bootstrap/bin/uv" python find 3.13)"
if [[ -e "$CODE_DIR/cv/.venv" ]]; then
  if [[ ! -x "$CODE_DIR/cv/.venv/bin/python" ]] || ! "$CODE_DIR/cv/.venv/bin/python" -c 'import sys; assert sys.version_info[:2] == (3, 13)' >/dev/null 2>&1; then
    echo "Existing code/cv/.venv is not a working Python 3.13 environment. Move it aside and rerun." >&2
    exit 1
  fi
else
  "$PYTHON_313" -m venv "$CODE_DIR/cv/.venv"
fi
"$CODE_DIR/cv/.venv/bin/python" -m pip install -r "$CODE_DIR/cv/requirements.txt"
"$CODE_DIR/cv/.venv/bin/python" -c 'import cv2'

echo "Installing Node dependencies and building the frontend..."
(cd "$CODE_DIR/backend" && npm ci --omit=dev)
(cd "$CODE_DIR/frontend" && npm ci && npm run build)
mkdir -p "$CODE_DIR/data"

echo "Installing systemd services..."
sudo tee /etc/systemd/system/scbe-cv.service >/dev/null <<EOF
# Managed by SCBE setup_ec2.sh
[Unit]
Description=SCBE computer vision service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$SERVICE_USER
WorkingDirectory=$CODE_DIR/cv
Environment="HOME=$HOME"
ExecStart="$CODE_DIR/cv/.venv/bin/gunicorn" --bind 127.0.0.1:5000 --workers 1 --threads 2 --timeout 900 app:app
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo tee /etc/systemd/system/scbe-node.service >/dev/null <<EOF
# Managed by SCBE setup_ec2.sh
[Unit]
Description=SCBE Node API and frontend
After=network.target scbe-cv.service
Wants=scbe-cv.service

[Service]
Type=simple
User=$SERVICE_USER
WorkingDirectory=$CODE_DIR/backend
Environment="NODE_ENV=production" "HOST=$BIND_HOST" "PORT=80" "CV_BASE_URL=http://127.0.0.1:5000"
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ExecStart="$NODE_DIR/bin/node" "$CODE_DIR/backend/server.js"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable scbe-cv.service scbe-node.service
sudo systemctl restart scbe-cv.service scbe-node.service

echo
if [[ "$BIND_HOST" == "0.0.0.0" ]]; then
  echo "Setup complete. Node listens on all interfaces on port 80; CV remains local."
  echo "Allow TCP port 80 in the EC2 security group only for trusted client IPs."
  echo "An HTTPS website cannot embed this HTTP service; HTTPS requires a domain and TLS proxy."
else
  echo "Setup complete. Both services listen only on the EC2 instance's loopback interface."
  echo "From your own computer, use: ssh -i <key.pem> -L 8080:127.0.0.1:80 ec2-user@<ec2-host>"
  echo "Then open http://127.0.0.1:8080 on your computer."
fi
echo "Check services: sudo systemctl status scbe-cv scbe-node"
echo "Follow logs:   sudo journalctl -fu scbe-cv  (or scbe-node)"
echo "OCR models may download on first use. Existing application data was not reset."
echo "WARNING: SCBE lacks production-grade authentication; do not expose it publicly."
