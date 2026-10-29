-- CV2-05b-3 owner runbook, step D.2 (owner decision 2026-10-28): delete the ad-hoc demo catalogue of the LOCAL dev
-- database before the real import. One transaction that cannot reach COMMIT unless every count is exactly what the
-- owner approved. Nothing here runs by itself; it is rehearsed on a scratch database by test/run-catalog-import.cjs.
--
--   docker exec -i keyif-postgres-1 psql -U keyif -d keyif_catalog -v ON_ERROR_STOP=1 \
--     -v expect_db=keyif_catalog -v ids="$(paste -sd, demo-product-ids.txt)" -f - < apps/worker/scripts/cleanup-demo-data.sql
--
-- `ids` is the file saved BEFORE this script (the 267 product ids of the two demo vendors); it is compared with the
-- database inside the transaction, so a stale or edited file aborts. Expected effects:
--   267 products (+ their images and assets), 1267 interaction_events, 9 designs and 9 rooms of demo@renoda.local,
--   the 2 demo vendor profiles and their 2 users. The 45 legacy products, their 3 vendors and everything else stay.
\set ON_ERROR_STOP on
\pset pager off
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TEMP TABLE guard ON COMMIT DROP AS SELECT :'expect_db'::text AS expect_db;
CREATE TEMP TABLE file_ids ON COMMIT DROP AS SELECT unnest(string_to_array(:'ids', ','))::text AS id;
DO $$
BEGIN
  IF current_database() <> (SELECT expect_db FROM guard) THEN
    RAISE EXCEPTION 'wrong database: % (expected %)', current_database(), (SELECT expect_db FROM guard);
  END IF;
END $$;

-- The demo set, scoped by identity (not by name alone).
CREATE TEMP TABLE demo_users ON COMMIT DROP AS
  SELECT id FROM users WHERE email IN ('renoda-acik-katalog@renoda.invalid', 'renoda-studyo@renoda.invalid');
CREATE TEMP TABLE demo_vendors ON COMMIT DROP AS
  SELECT id, user_id FROM vendor_profiles WHERE slug IN ('renoda-acik-katalog', 'renoda-studyo');
CREATE TEMP TABLE demo_products ON COMMIT DROP AS
  SELECT id FROM products WHERE vendor_id IN (SELECT id FROM demo_vendors);
CREATE TEMP TABLE demo_owner ON COMMIT DROP AS SELECT id FROM users WHERE email = 'demo@renoda.local';
CREATE TEMP TABLE demo_designs ON COMMIT DROP AS
  SELECT id, room_id FROM designs
   WHERE user_id = (SELECT id FROM demo_owner)
     AND (name LIKE 'Renoda Örnek Daire%' OR name LIKE 'Renoda Vitrin%');
CREATE TEMP TABLE demo_rooms ON COMMIT DROP AS
  SELECT id FROM rooms
   WHERE user_id = (SELECT id FROM demo_owner) AND is_template = false
     AND name IN ('Renoda Örnek Daire', 'Renoda Vitrin');
CREATE TEMP TABLE before_counts ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM products) AS products, (SELECT count(*) FROM designs) AS designs,
         (SELECT count(*) FROM rooms) AS rooms, (SELECT count(*) FROM users) AS users,
         (SELECT count(*) FROM vendor_profiles) AS vendors, (SELECT count(*) FROM interaction_events) AS events;

-- Pre-delete checks: every mismatch raises, so COMMIT is unreachable.
DO $$
DECLARE
  n bigint;
  r record;
  scan text[][] := ARRAY[
    ['products', 'demo_products', 'assets_3d.product_id,product_images.product_id,interaction_events.product_id'],
    ['vendor_profiles', 'demo_vendors', 'products.vendor_id'],
    ['users', 'demo_users', 'vendor_profiles.user_id'],
    ['designs', 'demo_designs', ''],
    ['rooms', 'demo_rooms', 'designs.room_id,room_openings.room_id']];
  i int;
BEGIN
  SELECT count(*) INTO n FROM demo_users;    IF n <> 2 THEN RAISE EXCEPTION 'demo users: % (expected 2)', n; END IF;
  SELECT count(*) INTO n FROM demo_vendors;  IF n <> 2 THEN RAISE EXCEPTION 'demo vendor profiles: % (expected 2)', n; END IF;
  SELECT count(*) INTO n FROM demo_products; IF n <> 267 THEN RAISE EXCEPTION 'demo products: % (expected 267)', n; END IF;
  SELECT count(*) INTO n FROM demo_owner;    IF n <> 1 THEN RAISE EXCEPTION 'demo@renoda.local users: % (expected 1)', n; END IF;
  SELECT count(*) INTO n FROM demo_designs;  IF n <> 9 THEN RAISE EXCEPTION 'demo designs: % (expected 9)', n; END IF;
  SELECT count(*) INTO n FROM demo_rooms;    IF n <> 9 THEN RAISE EXCEPTION 'demo rooms: % (expected 9)', n; END IF;
  -- the two profiles belong to exactly the two e-mail-matched users
  SELECT count(*) INTO n FROM demo_vendors v WHERE v.user_id IN (SELECT id FROM demo_users);
  IF n <> 2 THEN RAISE EXCEPTION 'demo vendor profiles not owned by the two demo users: % of 2', n; END IF;
  -- every demo design sits in one of the demo rooms and vice versa
  SELECT count(*) INTO n FROM demo_designs WHERE room_id NOT IN (SELECT id FROM demo_rooms);
  IF n <> 0 THEN RAISE EXCEPTION 'demo designs outside the demo rooms: %', n; END IF;
  -- the saved id file is exactly the database's set
  SELECT count(*) INTO n FROM file_ids;      IF n <> 267 THEN RAISE EXCEPTION 'ids file: % ids (expected 267)', n; END IF;
  SELECT count(*) INTO n FROM (SELECT id FROM demo_products EXCEPT SELECT id FROM file_ids) x;
  IF n <> 0 THEN RAISE EXCEPTION 'products missing from the ids file: %', n; END IF;
  SELECT count(*) INTO n FROM (SELECT id FROM file_ids EXCEPT SELECT id FROM demo_products) x;
  IF n <> 0 THEN RAISE EXCEPTION 'ids in the file that are not demo products: %', n; END IF;
  SELECT count(*) INTO n FROM interaction_events WHERE product_id IN (SELECT id FROM demo_products);
  IF n <> 1267 THEN RAISE EXCEPTION 'interaction events of the demo products: % (expected 1267)', n; END IF;
  -- Cascade scan from the catalog itself: any foreign key that points at a demo row must be one of the expected
  -- edges, otherwise the delete would silently remove (or detach) data nobody looked at.
  FOR i IN 1 .. array_length(scan, 1) LOOP
    FOR r IN
      SELECT cl.relname AS child, a.attname AS col
        FROM pg_constraint k
        JOIN pg_class cl ON cl.oid = k.conrelid
        JOIN pg_class f ON f.oid = k.confrelid
        JOIN pg_namespace ns ON ns.oid = f.relnamespace AND ns.nspname = 'public'
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
       WHERE k.contype = 'f' AND f.relname = scan[i][1]
    LOOP
      IF r.child || '.' || r.col = ANY (string_to_array(scan[i][3], ',')) THEN CONTINUE; END IF;
      EXECUTE format('SELECT count(*) FROM %I WHERE %I IN (SELECT id FROM %I)', r.child, r.col, scan[i][2]) INTO n;
      IF n <> 0 THEN RAISE EXCEPTION 'unexpected references: %.% -> % rows point at % rows', r.child, r.col, n, scan[i][1]; END IF;
    END LOOP;
  END LOOP;
END $$;

-- The deletes, each with its exact count, then the post-conditions.
DO $$
DECLARE n bigint;
BEGIN
  DELETE FROM interaction_events WHERE product_id IN (SELECT id FROM demo_products);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 1267 THEN RAISE EXCEPTION 'deleted % interaction events (expected 1267)', n; END IF;
  DELETE FROM designs WHERE id IN (SELECT id FROM demo_designs);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 9 THEN RAISE EXCEPTION 'deleted % designs (expected 9)', n; END IF;
  DELETE FROM rooms WHERE id IN (SELECT id FROM demo_rooms);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 9 THEN RAISE EXCEPTION 'deleted % rooms (expected 9)', n; END IF;
  DELETE FROM products WHERE id IN (SELECT id FROM demo_products);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 267 THEN RAISE EXCEPTION 'deleted % products (expected 267)', n; END IF;
  DELETE FROM vendor_profiles WHERE id IN (SELECT id FROM demo_vendors);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 2 THEN RAISE EXCEPTION 'deleted % vendor profiles (expected 2)', n; END IF;
  DELETE FROM users WHERE id IN (SELECT id FROM demo_users);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 2 THEN RAISE EXCEPTION 'deleted % users (expected 2)', n; END IF;
  -- whole-table post-conditions against the snapshot taken before the first delete
  SELECT products - (SELECT count(*) FROM products) INTO n FROM before_counts; IF n <> 267 THEN RAISE EXCEPTION 'products changed by % (expected 267)', n; END IF;
  SELECT designs - (SELECT count(*) FROM designs) INTO n FROM before_counts;   IF n <> 9 THEN RAISE EXCEPTION 'designs changed by % (expected 9)', n; END IF;
  SELECT rooms - (SELECT count(*) FROM rooms) INTO n FROM before_counts;       IF n <> 9 THEN RAISE EXCEPTION 'rooms changed by % (expected 9)', n; END IF;
  SELECT users - (SELECT count(*) FROM users) INTO n FROM before_counts;       IF n <> 2 THEN RAISE EXCEPTION 'users changed by % (expected 2)', n; END IF;
  SELECT vendors - (SELECT count(*) FROM vendor_profiles) INTO n FROM before_counts; IF n <> 2 THEN RAISE EXCEPTION 'vendor profiles changed by % (expected 2)', n; END IF;
  SELECT events - (SELECT count(*) FROM interaction_events) INTO n FROM before_counts; IF n <> 1267 THEN RAISE EXCEPTION 'events changed by % (expected 1267)', n; END IF;
END $$;
-- Reached only when every check above passed.
COMMIT;
\echo cleanup committed: 267 products, 1267 events, 9 designs, 9 rooms, 2 vendors, 2 users
