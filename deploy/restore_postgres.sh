#!/usr/bin/env sh
set -eu

# Restore a compressed PostgreSQL custom-format backup into a target database.
# Usage: ./deploy/restore_postgres.sh <dump-file> [target-db]
DUMP_FILE="${1:?Provide path to .dump file}"
TARGET_DB="${2:-${POSTGRES_DB:-receptionist}}"

docker compose -f docker-compose.prod.yml exec -T db \
  pg_restore -U "${POSTGRES_USER:-app}" -d "${TARGET_DB}" --clean --if-exists --no-owner --no-acl \
  < "${DUMP_FILE}"

echo "Restored ${DUMP_FILE} into ${TARGET_DB}"
