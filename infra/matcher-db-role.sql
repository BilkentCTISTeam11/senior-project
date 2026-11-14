-- M9-4 §3.1: the database role of the `matcher` container. Run it once by the operator, never from a migration (a role is cluster-level and
-- holds a password), in ONE psql session as the database owner, after `migrate` has created room_match_runs:
--
--   psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -v matcher_password="$(openssl rand -hex 24)" -v dbname=keyif -f infra/matcher-db-role.sql
--
-- then put the password into DATABASE_URL of infra/.env.matcher (postgresql://keyif_matcher:<password>@postgres:5432/keyif?schema=public).
-- The matcher reads rooms, crop metadata and the catalogue, and writes ONLY room_match_runs. It cannot read users, sessions, consents, orders
-- or designs, and it cannot create objects. Phase P1b adds a table here only when the algorithm needs it (review the list, do not widen it
-- to ALL TABLES). Rotation: `ALTER ROLE keyif_matcher PASSWORD '...'`, change .env.matcher, restart the matcher.
-- Remove: `DROP OWNED BY keyif_matcher; DROP ROLE keyif_matcher;`
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE keyif_matcher LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION CONNECTION LIMIT 5', :'matcher_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') \gexec
SELECT format('ALTER ROLE keyif_matcher PASSWORD %L', :'matcher_password')
WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') \gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO keyif_matcher', :'dbname') \gexec
GRANT USAGE ON SCHEMA public TO keyif_matcher;
-- Start from nothing: the role must not inherit what PUBLIC may have been given on these tables.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM keyif_matcher;

-- What the matcher reads (document, crop metadata, the catalogue it ranks against).
GRANT SELECT ON rooms, room_object_crops, products, product_images, product_image_vectors, assets_3d TO keyif_matcher;
-- What it writes: the run record, nothing else. (No DELETE: runs go with their room or account through the foreign keys.)
GRANT SELECT, INSERT, UPDATE ON room_match_runs TO keyif_matcher;
