#!/bin/sh
# The local Postgres the DB tests run on (npm run test:db), instead of PW Dev on
# Supabase: from Kampala every query to Frankfurt costs ~250 ms, so a test file
# ran for half an hour on one connection and a Wi-Fi blip or a closed lid lost it.
#
#   sh scripts/test-pg.sh init      once: create the cluster, the database, the schema, the data
#   sh scripts/test-pg.sh start     start it (it is not started at login)
#   sh scripts/test-pg.sh stop
#   sh scripts/test-pg.sh status
#   sh scripts/test-pg.sh refresh   re-copy PW Dev's register (after a migration: migrate, then refresh)
#   sh scripts/test-pg.sh migrate   apply new migrations to the local database
#
# Homebrew's postgresql@17 (PW Dev runs 17 too), its own cluster in .pgtest/
# (gitignored: it holds a copy of the register, contact details included — never
# commit it or copy it anywhere), port 54329, localhost and a private socket only,
# password auth. Never the system Postgres in /Library/PostgreSQL.
#
# The copy is PW Dev's register tables only: no Inbox* table (tests seed their
# own) and no migration history (migrate deploy writes the local one). Only the
# dev server, dev scripts and seeds use PW Dev; only the tests use this.
set -eu
cd "$(dirname "$0")/.."

BIN=/opt/homebrew/opt/postgresql@17/bin
DIR="$PWD/.pgtest"
DATA="$DIR/data"
PORT=54329

env_of() { node -e "process.loadEnvFile('.env'); process.stdout.write(process.env['$1'] ?? '')"; }

# The URL the tests use, from .env; refuse anything that isn't this local cluster.
local_url() {
	url=$(env_of TEST_DATABASE_URL)
	case "$url" in
	postgresql://*@localhost:$PORT/pwtest) printf %s "$url" ;;
	*) echo "TEST_DATABASE_URL in .env is missing or not this local database (localhost:$PORT/pwtest)." >&2; exit 1 ;;
	esac
}

running() { "$BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; }

start() {
	[ -d "$DATA" ] || { echo "No local test database yet: sh scripts/test-pg.sh init" >&2; exit 1; }
	running || "$BIN/pg_ctl" -D "$DATA" -l "$DIR/server.log" -w -s start
	echo "local test Postgres up on localhost:$PORT"
}

# The copy's source: PW Dev only — the production guard first, then PW Dev's own ref.
dev_url() {
	src=$(env_of DIRECT_URL)
	node --input-type=module -e "import { refuseProduction } from './scripts/not-production.mjs'; refuseProduction(process.argv[1]);" "$src"
	case "$src" in *gpcefworeuqwdeykwtze*) printf %s "$src" ;; *) echo "DIRECT_URL in .env is not PW Dev; nothing copied." >&2; exit 1 ;; esac
}

# The migrations can't build a database from nothing yet: 20261021200000_area_zone_and_tier
# needs Zone rows, which only ever came from the register import (on the later list).
# So, the way PW Dev was built: each migration in order, PW Dev's Zone rows copied in
# just before that one, and each recorded as applied so `migrate` applies only new ones.
build_schema() {
	url=$(local_url)
	src=$(dev_url)
	for m in prisma/migrations/*/; do
		name=$(basename "$m")
		if [ "$name" = 20261021200000_area_zone_and_tier ]; then
			cols=$("$BIN/psql" "$url" -qAt -c "SELECT string_agg(format('%I', column_name), ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Zone'")
			"$BIN/psql" "$src" -qAt -c "\\copy (SELECT $cols FROM public.\"Zone\") TO STDOUT" |
				"$BIN/psql" "$url" -v ON_ERROR_STOP=1 -q -c "\\copy public.\"Zone\" ($cols) FROM STDIN"
		fi
		"$BIN/psql" "$url" -v ON_ERROR_STOP=1 -q -f "$m/migration.sql"
		DIRECT_URL="$url" DATABASE_URL="$url" npx prisma migrate resolve --applied "$name" >/dev/null 2>&1 || { echo "could not record $name as applied" >&2; exit 1; }
		echo "applied $name"
	done
}

migrate() {
	url=$(local_url)
	DIRECT_URL="$url" DATABASE_URL="$url" npx prisma migrate deploy
}

# PW Dev's register → the local database: empty every local table but the
# migration history, then load PW Dev's data without the Inbox* tables.
refresh() {
	url=$(local_url)
	src=$(dev_url)
	"$BIN/psql" "$url" -v ON_ERROR_STOP=1 -qAt -c "
		DO \$\$ DECLARE t text; BEGIN
			SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') INTO t
			FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations';
			IF t IS NOT NULL THEN EXECUTE 'TRUNCATE ' || t || ' RESTART IDENTITY CASCADE'; END IF;
		END \$\$;"
	"$BIN/pg_dump" "$src" --data-only --schema=public --no-owner --no-privileges --disable-triggers \
		--exclude-table='public."Inbox"*' --exclude-table='public._prisma_migrations' |
		"$BIN/psql" "$url" -v ON_ERROR_STOP=1 -q -o /dev/null
	"$BIN/psql" "$url" -qAt -c "
		SELECT 'copied: ' || count(*) FILTER (WHERE n > 0) || ' tables with rows; Inbox* rows: '
			|| coalesce(sum(n) FILTER (WHERE name LIKE 'Inbox%'), 0)
		FROM (SELECT relname AS name, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', relname), false, true, '')))[1]::text::int AS n
		      FROM pg_stat_user_tables WHERE schemaname = 'public' AND relname <> '_prisma_migrations') c;"
}

init() {
	[ ! -d "$DATA" ] || { echo "$DATA already exists." >&2; exit 1; }
	[ -z "$(env_of TEST_DATABASE_URL)" ] || { echo "TEST_DATABASE_URL is already in .env but there is no cluster; remove the line first." >&2; exit 1; }
	mkdir -p "$DIR" && chmod 700 "$DIR"
	pw=$(openssl rand -hex 24)
	umask 077
	printf %s "$pw" >"$DIR/pwfile"
	"$BIN/initdb" -D "$DATA" -U pwtest --auth=scram-sha-256 --pwfile="$DIR/pwfile" -E UTF8 --locale=C >/dev/null
	rm -f "$DIR/pwfile"
	cat >>"$DATA/postgresql.conf" <<EOF

# pwapp test database (scripts/test-pg.sh)
port = $PORT
listen_addresses = 'localhost'
unix_socket_directories = '$DIR'
unix_socket_permissions = 0700
# A throwaway copy for tests: durability is not needed, speed is.
fsync = off
synchronous_commit = off
full_page_writes = off
EOF
	printf '\n# DB tests only (scripts/test-pg.sh): the local Postgres, not PW Dev\nTEST_DATABASE_URL=postgresql://pwtest:%s@localhost:%s/pwtest\n' "$pw" "$PORT" >>.env
	start
	url=$(local_url)
	"$BIN/psql" "postgresql://pwtest:$pw@localhost:$PORT/postgres" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE pwtest"
	# Supabase's roles: the migrations grant the public views to anon and authenticated (the paid test
	# checks those grants) and set default privileges for postgres, the role they run as there.
	"$BIN/psql" "$url" -v ON_ERROR_STOP=1 -q -c "CREATE ROLE postgres NOLOGIN; CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;"
	build_schema
	refresh
}

case "${1:-}" in
init) init ;;
start) start ;;
stop) running && "$BIN/pg_ctl" -D "$DATA" -m fast -w -s stop; echo "local test Postgres stopped" ;;
status) if running; then echo "running on localhost:$PORT"; else echo "stopped"; fi ;;
refresh) refresh ;;
migrate) migrate ;;
*) echo "usage: sh scripts/test-pg.sh init|start|stop|status|refresh|migrate" >&2; exit 2 ;;
esac
