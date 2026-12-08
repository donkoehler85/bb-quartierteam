#!/usr/bin/env bash
# Baut eine frische Testdatenbank auf und führt alle Datenbank-Tests aus.
# Voraussetzung: laufender PostgreSQL ≥ 15 (Umgebungsvariablen PGHOST/PGPORT/PGUSER), Superuser-Rechte.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=${DB:-bbtest}
psql -d postgres -q -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB"
psql -d "$DB" -q -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='bb_app') THEN CREATE ROLE bb_app LOGIN NOSUPERUSER NOBYPASSRLS; END IF; END \$\$"
export PGDATABASE=$DB
for f in migrations/*.sql; do psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null; done
run_sql() { echo "== tests/$1.sql"; psql -q -v ON_ERROR_STOP=1 -f "tests/$1.sql" 2>&1 | grep -E "FEHLGESCHLAGEN|ERROR|DETAIL|ALLE|CONTEXT" || true; }
for t in rls service-logs time-entries; do run_sql $t; done
echo "== dashboard-queries (vor v3, das weitere Testdaten anlegt)"; node --experimental-strip-types --test tests/dashboard-queries.test.mjs 2>&1 | grep -E "^# (pass|fail)"
run_sql v3
