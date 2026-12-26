#!/usr/bin/env bash
set -euo pipefail
umask 027

BASE_DIR="/opt/AgentOps-DSH"
IMAGE_FILE=""
IMAGE_NAME="agentops-dsh:latest"
BACKUP_PREFIX="agentops-dsh:backup"
CONTAINER="agentops-dsh"
SERVICE="dsh"
COMPOSE_FILE=""
LOCK_FILE="/var/lock/agentops-dsh/release.lock"
HEALTH_URL="http://127.0.0.1:3080/"
RELEASE_ID=""
ROLLBACK="false"
BUNDLE_DIR=""
INSTALL_FILES="false"

log() { printf '[agentops-dsh-deploy] %s\n' "$*"; }
die() { printf '[agentops-dsh-deploy] ERROR: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
Usage:
  deploy-agentops-dsh.sh --image FILE --release-id ID [options]
  deploy-agentops-dsh.sh --rollback --release-id ID [options]

Options:
  --base-dir DIR          Installed application directory. Default: /opt/AgentOps-DSH
  --image FILE            Image archive to load.
  --bundle-dir DIR        Directory containing docker-compose.yml, agentops.patch.yml, and bootstrap.mjs.
  --image-name NAME       Runtime image tag. Default: agentops-dsh:latest
  --backup-prefix NAME    Backup tag prefix. Default: agentops-dsh:backup
  --container NAME        Application container. Default: agentops-dsh
  --service NAME          Compose service. Default: dsh
  --compose-file FILE     Compose file. Default: <base-dir>/docker-compose.yml
  --lock-file FILE        Release lock. Default: /var/lock/agentops-dsh/release.lock
  --health-url URL        Health probe URL. Default: http://127.0.0.1:3080/
  --release-id ID         Release identifier used for rollback metadata.
  --rollback              Restore the image recorded for this release.
  --install-files         Install compose and patch files from --bundle-dir before release.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-dir) BASE_DIR="${2:?}"; shift 2 ;;
    --image) IMAGE_FILE="${2:?}"; shift 2 ;;
    --image-name) IMAGE_NAME="${2:?}"; shift 2 ;;
    --backup-prefix) BACKUP_PREFIX="${2:?}"; shift 2 ;;
    --container) CONTAINER="${2:?}"; shift 2 ;;
    --service) SERVICE="${2:?}"; shift 2 ;;
    --compose-file) COMPOSE_FILE="${2:?}"; shift 2 ;;
    --lock-file) LOCK_FILE="${2:?}"; shift 2 ;;
    --health-url) HEALTH_URL="${2:?}"; shift 2 ;;
    --release-id) RELEASE_ID="${2:?}"; shift 2 ;;
    --rollback) ROLLBACK="true"; shift ;;
    --install-files) INSTALL_FILES="true"; shift ;;
    --bundle-dir) BUNDLE_DIR="${2:?}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown argument: $1" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "run this script as root"
[[ -n "$BASE_DIR" && "$BASE_DIR" = /* ]] || die "--base-dir must be an absolute path"
if [[ "$INSTALL_FILES" == "true" ]]; then
  [[ -n "$BUNDLE_DIR" && "$BUNDLE_DIR" = /* ]] || die "--bundle-dir must be an absolute path with --install-files"
  [[ -f "$BUNDLE_DIR/docker-compose.yml" ]] || die "bundle compose file not found"
  [[ -f "$BUNDLE_DIR/agentops.patch.yml" ]] || die "bundle patch file not found"
  [[ -f "$BUNDLE_DIR/bootstrap.mjs" ]] || die "bundle bootstrap file not found"
  [[ -f "$BUNDLE_DIR/healthcheck.mjs" ]] || die "bundle healthcheck file not found"
  [[ -f "$BUNDLE_DIR/deploy-agentops-dsh.sh" ]] || die "bundle deployment script not found"
  install -d -m 0755 "$BASE_DIR"
  install -m 0644 "$BUNDLE_DIR/docker-compose.yml" "$BASE_DIR/docker-compose.yml"
  install -m 0644 "$BUNDLE_DIR/agentops.patch.yml" "$BASE_DIR/agentops.patch.yml"
  install -m 0644 "$BUNDLE_DIR/bootstrap.mjs" "$BASE_DIR/bootstrap.mjs"
  install -m 0644 "$BUNDLE_DIR/healthcheck.mjs" "$BASE_DIR/healthcheck.mjs"
  install -m 0755 "$BUNDLE_DIR/deploy-agentops-dsh.sh" "$BASE_DIR/deploy-agentops-dsh.sh"
fi
COMPOSE_FILE="${COMPOSE_FILE:-$BASE_DIR/docker-compose.yml}"
[[ -n "$RELEASE_ID" && "$RELEASE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || die "--release-id is required and must be path-safe"
[[ -f "$COMPOSE_FILE" ]] || die "compose file not found: $COMPOSE_FILE"
command -v docker >/dev/null || die "docker is not installed"
command -v flock >/dev/null || die "flock is not installed"
command -v curl >/dev/null || die "curl is not installed"
docker compose version >/dev/null 2>&1 || die "docker compose v2 is not installed"

compose() { docker compose --env-file "$BASE_DIR/.env" -f "$COMPOSE_FILE" "$@"; }

wait_for_health() {
  local attempt status
  for attempt in $(seq 1 90); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$CONTAINER" 2>/dev/null || true)"
    if [[ "$status" == "healthy" ]]; then
      log "health check passed (container=$status)"
      return 0
    fi
    if [[ "$status" == "running" ]] && docker exec "$CONTAINER" node /app/packages/agentops/deploy/healthcheck.mjs tcp://127.0.0.1:3080 >/dev/null 2>&1; then
      log "container is running and its internal Web port responds"
      return 0
    fi
    sleep 2
  done
  log "health check failed; container status: ${status:-unknown}"
  docker logs --tail 150 "$CONTAINER" 2>&1 || true
  return 1
}

RELEASES_DIR="$BASE_DIR/releases"
install -d -m 0750 "$RELEASES_DIR"
RELEASE_FILE="$RELEASES_DIR/$RELEASE_ID.env"

if [[ "$ROLLBACK" == "true" ]]; then
  [[ -f "$RELEASE_FILE" ]] || die "rollback metadata not found for release: $RELEASE_ID"
  # shellcheck disable=SC1090
  . "$RELEASE_FILE"
  [[ -n "${BACKUP_IMAGE_ID:-}" ]] || die "release has no recorded backup image id"
  log "rolling back $CONTAINER to image $BACKUP_IMAGE_ID"
  docker tag "$BACKUP_IMAGE_ID" "$IMAGE_NAME"
  compose up -d --no-deps --force-recreate "$SERVICE"
  wait_for_health
  log "rollback complete: release_id=$RELEASE_ID image_id=$BACKUP_IMAGE_ID"
  exit 0
fi

[[ -n "$IMAGE_FILE" && "$IMAGE_FILE" = /* ]] || die "--image must be an absolute path"
[[ -f "$IMAGE_FILE" ]] || die "image file not found: $IMAGE_FILE"
install -d -m 0750 "$(dirname "$LOCK_FILE")"
exec 9>"$LOCK_FILE"
flock -n 9 || die "another release is already running"

CURRENT_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$CONTAINER" 2>/dev/null || true)"
BACKUP_TAG=""
STAMP="$(date +%Y%m%d-%H%M%S)"
if [[ -n "$CURRENT_IMAGE_ID" ]]; then
  SHORT_ID="${CURRENT_IMAGE_ID#sha256:}"
  SHORT_ID="${SHORT_ID:0:8}"
  BACKUP_TAG="${BACKUP_PREFIX}-${STAMP}-${SHORT_ID}"
  log "backing up current image $CURRENT_IMAGE_ID as $BACKUP_TAG"
  docker tag "$CURRENT_IMAGE_ID" "$BACKUP_TAG"
else
  log "no current application container image to back up"
fi

install -d -m 0750 "$BASE_DIR/data" "$BASE_DIR/data/dsh" "$BASE_DIR/data/dsh/agentops" "$BASE_DIR/data/dsh/agentops/workspaces" "$BASE_DIR/data/agentops-outputs" "$BASE_DIR/releases"
chown -R 1000:1000 "$BASE_DIR/data/dsh" "$BASE_DIR/data/agentops-outputs"
log "loading image $IMAGE_FILE"
docker load -i "$IMAGE_FILE"
docker image inspect "$IMAGE_NAME" >/dev/null
NEW_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$IMAGE_NAME")"

log "recreating application service ${SERVICE}; persistent volumes stay untouched"
compose up -d --no-deps --force-recreate "$SERVICE"
wait_for_health

FINAL_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$CONTAINER")"
cat > "$RELEASE_FILE" <<EOF
BACKUP_TAG='$BACKUP_TAG'
BACKUP_IMAGE_ID='$CURRENT_IMAGE_ID'
IMAGE_ID='$FINAL_IMAGE_ID'
RELEASED_AT='$(date -u +%Y-%m-%dT%H:%M:%SZ)'
EOF
chmod 0600 "$RELEASE_FILE"
log "release complete: release_id=$RELEASE_ID image_id=$FINAL_IMAGE_ID backup_tag=${BACKUP_TAG:-none}"
