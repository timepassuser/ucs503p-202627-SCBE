#!/usr/bin/env bash
set -Eeuo pipefail

CODE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
DATA_DIR="$CODE_DIR/data"
SERVICES=(scbe-node.service scbe-cv.service)
STOPPED=()

if [[ "$(id -u)" == 0 ]]; then
  echo "Run this script as the EC2 login user, not root." >&2
  exit 1
fi
if [[ -L "$DATA_DIR" ]]; then
  echo "Refusing to reset a symlinked data directory: $DATA_DIR" >&2
  exit 1
fi
for command in systemctl sudo flock; do
  if ! command -v "$command" >/dev/null; then
    echo "Required command not found: $command" >&2
    exit 1
  fi
done
for service in "${SERVICES[@]}"; do
  case "$service" in
    scbe-node.service) expected="$CODE_DIR/backend" ;;
    scbe-cv.service) expected="$CODE_DIR/cv" ;;
  esac
  actual="$(systemctl show "$service" --property=WorkingDirectory --value)"
  if [[ "$actual" != "$expected" ]]; then
    echo "Refusing to reset: $service does not belong to this checkout ($expected)." >&2
    exit 1
  fi
done

echo "WARNING: this permanently deletes application data in $DATA_DIR."
echo "All accounts, sessions, courses, exams, formats, uploads, PDFs, and complaints will be lost."
echo "No accounts will be created. Deployment lock and deployment marker will be retained."
echo "Stop any manually started Node or CV processes before continuing."
printf 'Type RESET to continue: '
if ! IFS= read -r confirmation || [[ "$confirmation" != RESET ]]; then
  echo "Cancelled; no data was deleted."
  exit 1
fi

sudo -v
mkdir -p -- "$DATA_DIR"
if [[ -L "$DATA_DIR/.deploy.lock" || ( -e "$DATA_DIR/.deploy.lock" && ! -f "$DATA_DIR/.deploy.lock" ) ]]; then
  echo "Refusing to use an unsafe deployment lock file." >&2
  exit 1
fi
exec 9>>"$DATA_DIR/.deploy.lock"
if ! flock -n 9; then
  echo "A deployment or reset is running; try again later." >&2
  exit 1
fi

restore_services() {
  local status=$?
  trap - EXIT
  for service in "${STOPPED[@]}"; do
    echo "Starting $service..."
    if ! sudo systemctl start "$service"; then
      echo "Could not start $service; inspect it with systemctl status $service." >&2
      status=1
    fi
  done
  exit "$status"
}
trap restore_services EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for service in "${SERVICES[@]}"; do
  if systemctl is-active --quiet "$service"; then
    STOPPED+=("$service")
    echo "Stopping $service..."
    sudo systemctl stop "$service"
  fi
done

find "$DATA_DIR" -mindepth 1 -maxdepth 1 ! -name '.deploy.lock' ! -name '.last-deployed-commit' -exec rm -rf -- {} +
echo "Application data deleted. The services will recreate empty storage on startup."
