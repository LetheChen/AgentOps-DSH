#!/usr/bin/env bash
set -euo pipefail
umask 027

BASE_DIR="/opt/Process_Prediction"
IMAGE_FILE=""
RELEASE_ID=""
ROLLBACK="false"
IMAGE_NAME="process-prediction:latest"
BACKUP_PREFIX="process-prediction:backup"
CONTAINER="process-prediction"
SERVICE="process-prediction"
COMPOSE_FILE=""
ENV_FILE=""
LOCK_FILE="/tmp/process-prediction-release.lock"
HEALTH_URL="http://127.0.0.1:9000/health"

log() { printf '[process-prediction-deploy] %s\n' "$*"; }
die() { printf '[process-prediction-deploy] ERROR: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
Usage:
  deploy-process-prediction.sh --image FILE --release-id ID [options]
  deploy-process-prediction.sh --rollback --release-id ID [options]

Options:
  --base-dir DIR        Installed application directory. Default: /opt/Process_Prediction
  --image FILE          Image archive to load.
  --release-id ID       Release identifier used for rollback metadata.
  --rollback            Restore the image recorded for this release.
  --compose-file FILE   Compose file. Default: <base-dir>/docker-compose.yml
  --env-file FILE       Env file. Default: <base-dir>/.env
  --lock-file FILE      Release lock. Default: /tmp/process-prediction-release.lock
  --health-url URL      Health probe URL. Default: http://127.0.0.1:9000/health
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-dir) BASE_DIR="${2:?}"; shift 2 ;;
    --image) IMAGE_FILE="${2:?}"; shift 2 ;;
    --release-id) RELEASE_ID="${2:?}"; shift 2 ;;
    --rollback) ROLLBACK="true"; shift ;;
    --compose-file) COMPOSE_FILE="${2:?}"; shift 2 ;;
    --env-file) ENV_FILE="${2:?}"; shift 2 ;;
    --lock-file) LOCK_FILE="${2:?}"; shift 2 ;;
    --health-url) HEALTH_URL="${2:?}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown argument: $1" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "run this script as root"
[[ -n "$BASE_DIR" && "$BASE_DIR" = /* ]] || die "--base-dir must be an absolute path"
[[ -n "$RELEASE_ID" && "$RELEASE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || die "--release-id is required and must be path-safe"
COMPOSE_FILE="${COMPOSE_FILE:-$BASE_DIR/docker-compose.yml}"
ENV_FILE="${ENV_FILE:-$BASE_DIR/.env}"
[[ -f "$COMPOSE_FILE" ]] || die "compose file not found: $COMPOSE_FILE"
[[ -f "$ENV_FILE" ]] || die "env file not found: $ENV_FILE"
command -v docker >/dev/null || die "docker is not installed"
command -v curl >/dev/null || die "curl is not installed"
command -v flock >/dev/null || die "flock is not installed"
docker compose version >/dev/null 2>&1 || die "docker compose v2 is not installed"

compose() { docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }

wait_for_health() {
  local attempt
  for attempt in $(seq 1 90); do
    if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then
      log "health check passed"
      return 0
    fi
    sleep 2
  done
  log "health check failed"
  compose logs --tail 120 "$CONTAINER" >&2 || true
  return 1
}

RELEASES_DIR="$BASE_DIR/releases"
BACKUPS_DIR="$BASE_DIR/backups"
install -d -m 0750 "$RELEASES_DIR"
RELEASE_FILE="$RELEASES_DIR/$RELEASE_ID.env"

if [[ "$ROLLBACK" == "true" ]]; then
  [[ -f "$RELEASE_FILE" ]] || die "rollback metadata not found: $RELEASE_FILE"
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
exec 9>"$LOCK_FILE"
flock -n 9 || die "another release is already running"

install -d -m 0750 "$BASE_DIR/data" "$BASE_DIR/data/keys" "$BASE_DIR/data/staging" "$BASE_DIR/data/published" "$BACKUPS_DIR"

if [[ -f "$BASE_DIR/data/app.db" ]]; then
  DB_BACKUP="$BACKUPS_DIR/app-$(date +%Y%m%d-%H%M%S).db"
  cp -a "$BASE_DIR/data/app.db" "$DB_BACKUP"
  chmod 0600 "$DB_BACKUP"
  log "backed up SQLite database to $DB_BACKUP"
fi

CURRENT_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$CONTAINER" 2>/dev/null || true)"
BACKUP_TAG=""
STAMP="$(date +%Y%m%d-%H%M%S)"
if [[ -n "$CURRENT_IMAGE_ID" ]]; then
  EXISTING_BACKUP_TAG="$(docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$CURRENT_IMAGE_ID" 2>/dev/null | grep -m1 "^${BACKUP_PREFIX}-" || true)"
  if [[ -n "$EXISTING_BACKUP_TAG" ]]; then
    BACKUP_TAG="$EXISTING_BACKUP_TAG"
    log "reusing existing backup tag $BACKUP_TAG for $CURRENT_IMAGE_ID"
  else
    SHORT_ID="${CURRENT_IMAGE_ID#sha256:}"
    SHORT_ID="${SHORT_ID:0:8}"
    BACKUP_TAG="${BACKUP_PREFIX}-${STAMP}-${SHORT_ID}"
    log "backing up current image $CURRENT_IMAGE_ID as $BACKUP_TAG"
    docker tag "$CURRENT_IMAGE_ID" "$BACKUP_TAG"
  fi
else
  log "no current application container image to back up"
fi

log "loading image $IMAGE_FILE"
docker load -i "$IMAGE_FILE"
docker image inspect "$IMAGE_NAME" >/dev/null
NEW_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$IMAGE_NAME")"

log "recreating application service ${SERVICE}; persistent data stays untouched"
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
