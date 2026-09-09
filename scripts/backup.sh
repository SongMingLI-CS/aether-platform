#!/usr/bin/env bash
# ============================================================
# Aether Platform - MySQL backup via docker compose (local/ops)
#
#   Usage:  DB_PASSWORD=<password> bash scripts/backup.sh
#   Keeps the newest 14 backups under ./backups/ by default.
#
#   Restore (README + docs/ops_backup_restore.md for details):
#     gunzip < backups/aether-<timestamp>.sql.gz \
#       | docker compose exec -T mysql mysql -uroot -p"$DB_PASSWORD" aether_db
# ============================================================
set -euo pipefail

# Root of the repository (one level up from this script).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

DB_PASSWORD="${DB_PASSWORD:-aether-dev-password}"
DB_NAME="${DB_NAME:-aether_db}"
KEEP="${KEEP:-14}"
BACKUP_DIR="${ROOT_DIR}/backups"

mkdir -p "$BACKUP_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="${BACKUP_DIR}/aether-${STAMP}.sql.gz"

echo ">> Backing up database '${DB_NAME}' to ${OUT_FILE} ..."
docker compose -f "${ROOT_DIR}/docker-compose.yml" exec -T mysql \
  mysqldump --single-transaction --routines -uroot -p"${DB_PASSWORD}" "${DB_NAME}" \
  | gzip > "${OUT_FILE}"

# Prune old backups, keep the newest $KEEP.
ls -1t "${BACKUP_DIR}"/aether-*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f "$old"
  echo ">> Pruned old backup: ${old}"
done

SIZE=$(du -h "${OUT_FILE}" | cut -f1)
echo ">> Backup complete: ${OUT_FILE} (${SIZE})"
