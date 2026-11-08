#!/usr/bin/env bash
# M9-1b: owner-run helper for the LOCAL database keyif_m9_catalog (spec docs/tasks/mobile/M9-1b-catalog-import-spec.md, section 4).
#
#   m9-catalog-db.sh create            create the empty database (once)
#   m9-catalog-db.sh migrate           prisma migrate deploy against keyif_m9_catalog only
#   m9-catalog-db.sh import [args...]  run the live-mirror importer on keyif_m9_catalog (dry run unless args say --apply); adds --tool-commit
#   m9-catalog-db.sh import-room-db [args...]  the explicit second step: the same importer on keyif_m9 (adds --target keyif_m9
#                                       --allow-room-db keyif_m9), after proving the connection really lands on keyif_m9
#
# The URL is hard-coded: the same local dev role as apps/api/.env (no secret), host localhost, port 5432. Whatever DATABASE_URL or
# M9_CATALOG_DATABASE_URL the caller has is discarded first. apps/api/prisma.config.ts loads apps/api/.env, which points at keyif_m9,
# but dotenv never overrides a variable that is already set, so the exported value wins; the check below proves it before any migration.
set -euo pipefail

DB="keyif_m9_catalog"
URL="postgresql://keyif:keyif@localhost:5432/${DB}?schema=public"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"

unset DATABASE_URL M9_CATALOG_DATABASE_URL PGOPTIONS
export DATABASE_URL="$URL"
export M9_CATALOG_DATABASE_URL="$URL"
# The published port reports the container's bridge address as inet_server_addr(); the importer accepts exactly this one.
# First network address only (a container on several networks lists several); anything that is not one IPv4 address is dropped.
M9_CATALOG_SERVER_ADDR="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' keyif-postgres-1 2>/dev/null | awk '{print $1}' || true)"
if ! [[ "$M9_CATALOG_SERVER_ADDR" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then M9_CATALOG_SERVER_ADDR=""; fi
export M9_CATALOG_SERVER_ADDR

current_database() {
  (cd "$ROOT" && pnpm --silent --filter @keyif/worker exec node -e '
    const pg = require("pg");
    const u = new URL(process.env.DATABASE_URL); u.search = "";
    const c = new pg.Client({ connectionString: u.href, connectionTimeoutMillis: 5000 });
    c.connect().then(() => c.query("SELECT current_database() AS db")).then((r) => { console.log(r.rows[0].db); return c.end(); })
      .catch((e) => { console.error(e.code || "connect_failed"); process.exit(1); });
  ')
}

case "${1:-}" in
  create)
    # Precedent: docs/tasks/mobile/M8-05-verification.md (the Postgres container publishes localhost:5432).
    docker exec -i keyif-postgres-1 psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${DB}"
    ;;
  migrate)
    actual="$(current_database)"
    if [ "$actual" != "$DB" ]; then
      echo "refusing: connected to '$actual', expected '$DB'" >&2
      exit 1
    fi
    cd "$ROOT" && pnpm --filter @keyif/api exec prisma migrate deploy
    ;;
  import)
    shift
    cd "$ROOT" && pnpm --filter @keyif/worker exec node --import tsx src/catalog-import/live-mirror.ts \
      --tool-commit "$(git rev-parse HEAD)" "$@"
    ;;
  import-room-db)
    shift
    # Same local role, host and port; only the path differs. DATABASE_URL follows so nothing in this process points elsewhere.
    ROOM_DB="keyif_m9"
    export DATABASE_URL="postgresql://keyif:keyif@localhost:5432/${ROOM_DB}?schema=public"
    export M9_CATALOG_DATABASE_URL="$DATABASE_URL"
    actual="$(current_database)"
    if [ "$actual" != "$ROOM_DB" ]; then
      echo "refusing: connected to '$actual', expected '$ROOM_DB'" >&2
      exit 1
    fi
    cd "$ROOT" && pnpm --filter @keyif/worker exec node --import tsx src/catalog-import/live-mirror.ts \
      --tool-commit "$(git rev-parse HEAD)" --target "$ROOM_DB" --allow-room-db "$ROOM_DB" "$@"
    ;;
  *)
    echo "usage: $0 create | migrate | import [args] | import-room-db [args]" >&2
    exit 2
    ;;
esac
