#!/usr/bin/env sh
set -eu

# Create a compressed PostgreSQL custom-format backup from the Compose db service.
BACKUP_DIR="${1:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/voxora-${TIMESTAMP}.dump"

mkdir -p "${BACKUP_DIR}"
docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U "${POSTGRES_USER:-app}" -d "${POSTGRES_DB:-receptionist}" -Fc --no-owner --no-acl \
  > "${OUT_FILE}"

echo "Backup written to ${OUT_FILE}"
