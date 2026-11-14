-- M9-4 §3.1: the database role of the `matcher` container. Run it once by the operator, never from a migration (a role is cluster-level and
-- holds a password), in ONE psql session as the database owner, after `migrate` has created room_match_runs:
--
--   psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -v dbname=keyif -f infra/matcher-db-role.sql      (it asks for the new password: it never goes on a command line)
--
-- then put the password into DATABASE_URL of infra/.env.matcher (postgresql://keyif_matcher:<password>@postgres:5432/keyif?schema=public).
-- The matcher reads columns of rooms and crop metadata (never users, sessions, consents, orders or designs) and writes ONLY room_match_runs,
-- and there only the result columns. Phase P1b adds catalogue columns here only when the algorithm needs them (never ALL TABLES). Rotation: `ALTER ROLE keyif_matcher PASSWORD '...'`, change .env.matcher, restart the matcher.
-- Remove: `DROP OWNED BY keyif_matcher; DROP ROLE keyif_matcher;`
\set ON_ERROR_STOP on

-- Asked for unless it was passed with -v matcher_password=... (do that only for a throw-away database).
\if :{?matcher_password}
\else
  \prompt 'New password for keyif_matcher: ' matcher_password
\endif
SELECT format('CREATE ROLE keyif_matcher LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION CONNECTION LIMIT 5', :'matcher_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') \gexec
SELECT format('ALTER ROLE keyif_matcher PASSWORD %L', :'matcher_password')
WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') \gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO keyif_matcher', :'dbname') \gexec
GRANT USAGE ON SCHEMA public TO keyif_matcher;
-- Start from nothing: the role must not inherit what PUBLIC may have been given on these tables.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM keyif_matcher;

-- What the matcher reads: only the columns the P1a code uses (the room document and owner, crop metadata). Phase P1b adds the catalogue
-- columns it ranks against (products, product_images, product_image_vectors) here, by name, when the algorithm needs them.
GRANT SELECT (id, user_id, source, deleted_at, document) ON rooms TO keyif_matcher;
GRANT SELECT (room_id, object_ref, kind, index, storage_key, sha256, bytes, width, height, azimuth_bin, meta) ON room_object_crops TO keyif_matcher;
-- What it writes: the run record, nothing else, and not its identity or the editor's `decisions`. (No DELETE: runs go with their room or
-- account, and the API prunes them.)
GRANT SELECT ON room_match_runs TO keyif_matcher;
GRANT INSERT (id, room_id, user_id, pass, doc_hash, crop_hash, matcher_version) ON room_match_runs TO keyif_matcher;
GRANT UPDATE (status, proposal, counts, params, catalogue_version, error_code, attempts, finished_at, updated_at) ON room_match_runs TO keyif_matcher;

-- A runaway query must not hold the database. And no role (this one included) may create objects in public (PostgreSQL 14 and older
-- grant CREATE on it to PUBLIC; 15 and later do not, and the REVOKE is then a no-op).
ALTER ROLE keyif_matcher SET statement_timeout = '30s';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
