-- LOC-05 (owner decision 2026-11-08): the platform's own catalogue vendors, Renoda Stüdyo and Renoda Açık Katalog,
-- get one store at Bilkent Üniversitesi (Çankaya, Ankara), so the store map and the city filter on Discover have a
-- location for them. The catalogue importer creates these vendors without any store location.
--
-- Data only and idempotent: a vendor that does not exist (local, test and e2e databases) or that already has a store
-- location is left untouched. geom is filled by the store_locations_geom_trg trigger from latitude/longitude.
INSERT INTO store_locations (id, vendor_id, name, address, city, district, latitude, longitude, created_at, updated_at)
SELECT gen_random_uuid()::text,
       v.id,
       'Bilkent Üniversitesi',
       'Üniversiteler Mahallesi, Bilkent Üniversitesi, 06800',
       'Ankara',
       'Çankaya',
       39.8687,
       32.7483,
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP
FROM vendor_profiles v
WHERE v.slug IN ('renoda-studyo', 'renoda-acik-katalog')
  AND NOT EXISTS (SELECT 1 FROM store_locations sl WHERE sl.vendor_id = v.id);
