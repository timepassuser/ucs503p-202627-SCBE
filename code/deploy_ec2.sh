#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
TARGET_REF="${1:-refs/remotes/origin/master}"
TARGET="$(git rev-parse --verify "${TARGET_REF}^{commit}")"
NODE_DIR="${HOME}/.local/share/scbe/node-v24.13.0-linux-x64/bin"
MARKER="$ROOT/code/data/.last-deployed-commit"

if [[ "$(git symbolic-ref --quiet --short HEAD || true)" != "master" ]]; then
  echo "Deployment requires the existing master branch; no branch was changed." >&2
  exit 1
fi
if [[ -n "$(git status --porcelain --untracked-files=all)" ]]; then
  echo "Deployment stopped: the EC2 checkout has local changes or untracked files." >&2
  git status --short >&2
  exit 1
fi
if [[ ! -x "$NODE_DIR/node" || ! -x "$ROOT/code/cv/.venv/bin/python" ]]; then
  echo "Run code/setup_ec2.sh once before enabling automatic deployment." >&2
  exit 1
fi
if ! command -v flock >/dev/null; then
  echo "flock is required to prevent overlapping deployments." >&2
  exit 1
fi

mkdir -p "$ROOT/code/data"
exec 9>"$ROOT/code/data/.deploy.lock"
flock -n 9 || { echo "Another deployment is running." >&2; exit 1; }

PREVIOUS=""
if [[ -f "$MARKER" ]]; then
  PREVIOUS="$(cat "$MARKER")"
fi
if [[ ! "$PREVIOUS" =~ ^[0-9a-f]{40}$ ]] || ! git cat-file -e "${PREVIOUS}^{commit}" 2>/dev/null || ! git merge-base --is-ancestor "$PREVIOUS" "$TARGET"; then
  PREVIOUS=""
fi

if ! git merge-base --is-ancestor HEAD "$TARGET"; then
  echo "Deployment stopped: the target is not a fast-forward of the EC2 checkout." >&2
  exit 1
fi
git merge --ff-only "$TARGET"
export PATH="$NODE_DIR:$PATH"

changed() {
  [[ -z "$PREVIOUS" ]] || ! git diff --quiet "$PREVIOUS" "$TARGET" -- "$@"
}

restart_node=0
restart_cv=0
if changed code/backend; then
  echo "Installing backend dependencies..."
  (cd code/backend && npm ci --omit=dev)
  restart_node=1
fi
if changed code/frontend; then
  echo "Installing frontend dependencies and building..."
  (cd code/frontend && npm ci && npm run build)
  restart_node=1
fi
if changed code/cv/requirements.txt; then
  echo "Installing CV dependencies..."
  code/cv/.venv/bin/python -m pip install -r code/cv/requirements.txt
fi
if changed code/cv code/SCBE_OCR_Templates; then
  restart_cv=1
fi

if (( restart_cv )); then
  echo "Checking OpenCV import..."
  if ! code/cv/.venv/bin/python -c 'import cv2'; then
    echo "OpenCV could not load. On Amazon Linux 2023, check native dependencies, including: sudo dnf install -y libglvnd-glx" >&2
    exit 1
  fi
  echo "Restarting CV service..."
  sudo -n systemctl restart scbe-cv.service
fi
if (( restart_node )); then
  echo "Restarting Node service..."
  sudo -n systemctl restart scbe-node.service
fi

wait_for_health() {
  local service="$1"
  local url="$2"
  local deadline=$((SECONDS + 120))
  echo "Waiting up to 120 seconds for $service health check..."
  while (( SECONDS < deadline )); do
    if curl --fail --silent --max-time 5 "$url" >/dev/null 2>&1; then
      echo "$service is ready."
      return 0
    fi
    sleep 2
  done
  echo "$service did not become healthy at $url." >&2
  systemctl show "$service" --property=ActiveState,SubState,Result,ExecMainCode,ExecMainStatus,NRestarts --no-pager >&2 || true
  echo "On EC2, inspect the service: sudo journalctl -u $service -n 100 --no-pager" >&2
  return 1
}

if (( restart_node )); then
  wait_for_health scbe-node.service http://127.0.0.1/api/health
fi
if (( restart_cv )); then
  wait_for_health scbe-cv.service http://127.0.0.1:5000/api/health
fi

printf '%s\n' "$TARGET" > "$MARKER.tmp"
mv -f "$MARKER.tmp" "$MARKER"
echo "Deployed $TARGET successfully."
