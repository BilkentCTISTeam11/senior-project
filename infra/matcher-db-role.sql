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

-- What the matcher reads: only the columns its code uses (the room document and owner, crop metadata, and from P1b the catalogue columns it
-- ranks against, named one by one in apps/worker/src/room-match/catalogue.ts). No product name, description, price, URL or vendor data other than
-- the approval status; a new column read needs a new line here.
GRANT SELECT (id, user_id, source, deleted_at, document) ON rooms TO keyif_matcher;
-- P3 (table and shelf items): the capture's lane summary, read by its own query so a missing grant costs the lane proposals only (every run ends
-- PARTIAL until it is applied), never a run. Guarded: applied before the API migration 20261114160000_room_detection_summary (it creates the
-- column), the grant is skipped with a NOTICE and every other grant of this file still lands. Deploy order: that migration, re-apply this file, then the worker.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'rooms' AND column_name = 'detection_summary') THEN
    GRANT SELECT (detection_summary) ON rooms TO keyif_matcher;
  ELSE
    RAISE NOTICE 'detection_summary missing: apply the API migration 20261114160000_room_detection_summary, then re-run this file';
  END IF;
END
$$;
GRANT SELECT (room_id, object_ref, kind, index, storage_key, sha256, bytes, width, height, azimuth_bin, meta) ON room_object_crops TO keyif_matcher;
-- P1b catalogue (read only): products that are live and placeable, their category tree, GLB bounds, families, image ids and SigLIP 2 vectors,
-- and the proxy templates of the GENERIC tier.
GRANT SELECT (id, vendor_id, category_id, width, height, depth, anchor_type, status, deleted_at, taken_down_at, kind, is_bundle, updated_at) ON products TO keyif_matcher;
GRANT SELECT (id, parent_id, slug) ON categories TO keyif_matcher;
GRANT SELECT (id, status) ON vendor_profiles TO keyif_matcher;
GRANT SELECT (product_id, is_current, status, version, bounds_width, bounds_height, bounds_depth) ON assets_3d TO keyif_matcher;
GRANT SELECT (product_id, family_id) ON product_family_members TO keyif_matcher;
GRANT SELECT (id, product_id, sort_order) ON product_images TO keyif_matcher;
GRANT SELECT (image_id, model, revision, source, vec, lab) ON product_image_vectors TO keyif_matcher;
GRANT SELECT (id, code, category_id, capture_keys, anchor_type, fixture_type, status, bounds_width, bounds_depth, bounds_height,
              width_min_cm, width_max_cm, depth_min_cm, depth_max_cm, height_min_cm, height_max_cm) ON proxy_mesh_templates TO keyif_matcher;
-- P2 (openings): the 1:1 door/window spec of the `kapi` / `pencere` products, by column (the fit of a product to a scanned door or window).
GRANT SELECT (product_id, opening_type, operation, clear_width, clear_height, sill_height, stack_hint, slide_mode) ON product_opening_specs TO keyif_matcher;
-- P1d-2 (calibration): the owner's APPROVED per-family thresholds, five columns, read only (no evidence, labels or creator ids). Guarded like detection_summary:
-- applied before the API migration 20261114150000_room_match_calibration (it creates the table), the grant is skipped with a NOTICE and every other grant of
-- this file still lands (runs then carry no AUTO tier). Deploy order: that migration, re-apply this file, then the worker. The matcher has no access to
-- room_match_calibration_labels at all (the owner's labels are the API's).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'room_match_threshold_configs') THEN
    GRANT SELECT (id, status, matcher_version, params, decided_at) ON room_match_threshold_configs TO keyif_matcher;
  ELSE
    RAISE NOTICE 'room_match_threshold_configs missing: apply the API migration 20261114150000_room_match_calibration, then re-run this file';
  END IF;
END
$$;
-- Audit 2026-11-15 S4: the matcher asks, per account, the one yes/no the API's gate answers at Save (ROOM_DETECTOR; for photos also the live DETECTOR and OBJECT_PHOTOS
-- consents) through two SECURITY DEFINER functions: it never reads `users` or `user_consents`. Guarded like the grants above: applied before the API migration
-- 20261114170000_room_match_gate_functions, the grant is skipped with a NOTICE; until then every gate answers NO (the matcher opens no run and works on none: fail closed).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'matcher_room_allowed')
     AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'matcher_photo_allowed') THEN
    GRANT EXECUTE ON FUNCTION public.matcher_room_allowed(text) TO keyif_matcher;
    GRANT EXECUTE ON FUNCTION public.matcher_photo_allowed(text) TO keyif_matcher;
  ELSE
    RAISE NOTICE 'matcher_room_allowed / matcher_photo_allowed missing: apply the API migration 20261114170000_room_match_gate_functions, then re-run this file';
  END IF;
END
$$;
-- What it writes: the run record, nothing else, and not its identity or the editor's `decisions`. (No DELETE: runs go with their room or
-- account, and the API prunes them.)
-- Read by column too: the proposal, counts, params and the editor's `decisions` are not for the matcher to read back.
GRANT SELECT (id, room_id, user_id, pass, status, doc_hash, crop_hash, matcher_version, attempts, created_at, updated_at) ON room_match_runs TO keyif_matcher;
GRANT INSERT (id, room_id, user_id, pass, doc_hash, crop_hash, matcher_version) ON room_match_runs TO keyif_matcher;
GRANT UPDATE (status, proposal, counts, params, catalogue_version, error_code, attempts, finished_at, updated_at) ON room_match_runs TO keyif_matcher;

-- A runaway query must not hold the database. And no role (this one included) may create objects in public (PostgreSQL 14 and older
-- grant CREATE on it to PUBLIC; 15 and later do not, and the REVOKE is then a no-op).
ALTER ROLE keyif_matcher SET statement_timeout = '30s';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
