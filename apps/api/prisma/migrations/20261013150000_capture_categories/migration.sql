-- M8-20: preserve existing category identity, hierarchy, status and admin edits.
-- Missing/depth-2 parents and parents holding products are deliberately skipped.
-- Placement defaults are added only to categories without products; a fresh seed supplies skipped rows later.

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
VALUES (gen_random_uuid()::text, NULL, 'Yapı Elemanları', 'Building Elements', 'yapi-elemanlari', 0, 3, 'ACTIVE')
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Kapı', 'Doors', 'kapi', p.depth + 1, 0, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'yapi-elemanlari' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Pencere', 'Windows', 'pencere', p.depth + 1, 1, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'yapi-elemanlari' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Duvar Kağıdı', 'Wallpaper', 'duvar-kagidi', p.depth + 1, 2, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'yapi-elemanlari' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Perde', 'Curtains', 'perde', p.depth + 1, 3, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'yapi-elemanlari' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Stor', 'Blinds', 'stor', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'yapi-elemanlari' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Korniş', 'Curtain Rods', 'kornis', p.depth + 1, 5, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'yapi-elemanlari' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Spot', 'Spotlights', 'spot', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'aydinlatma' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'LED Şerit', 'LED Strips', 'led-serit', p.depth + 1, 5, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'aydinlatma' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Plafonyer', 'Ceiling Lights', 'plafonyer', p.depth + 1, 6, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'aydinlatma' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Ray Spot', 'Track Lights', 'ray-spot', p.depth + 1, 7, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'aydinlatma' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Set', 'Sets', 'set', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'mobilya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Puf', 'Poufs', 'puf', p.depth + 1, 3, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'oturma-grubu' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Tabure ve Bar Taburesi', 'Stools & Bar Stools', 'tabure', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'oturma-grubu' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'TV Ünitesi', 'TV Units', 'tv-unitesi', p.depth + 1, 1, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'depolama' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Konsol ve Dresuar', 'Sideboards & Consoles', 'konsol-dresuar', p.depth + 1, 2, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'depolama' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Şifonyer', 'Chests of Drawers', 'sifonyer', p.depth + 1, 3, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'depolama' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Vitrin', 'Display Cabinets', 'vitrin', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'depolama' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Ayakkabılık ve Portmanto', 'Shoe Cabinets & Coat Racks', 'ayakkabilik-portmanto', p.depth + 1, 5, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'depolama' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Çalışma Odası', 'Home Office', 'calisma-odasi', p.depth + 1, 5, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'mobilya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Çalışma Masası', 'Desks', 'calisma-masasi', p.depth + 1, 0, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'calisma-odasi' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Çalışma Koltuğu', 'Office Chairs', 'calisma-koltugu', p.depth + 1, 1, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'calisma-odasi' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Çocuk Odası', 'Kids'' Room', 'cocuk-odasi', p.depth + 1, 6, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'mobilya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Çocuk Karyolası', 'Kids'' Beds', 'cocuk-karyolasi', p.depth + 1, 0, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'cocuk-odasi' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Ranza', 'Bunk Beds', 'ranza', p.depth + 1, 1, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'cocuk-odasi' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Beşik', 'Cribs', 'besik', p.depth + 1, 2, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'cocuk-odasi' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Bitki', 'Plants', 'bitki', p.depth + 1, 3, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'dekorasyon' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
VALUES (gen_random_uuid()::text, NULL, 'Beyaz Eşya', 'Home Appliances', 'beyaz-esya', 0, 4, 'ACTIVE')
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Buzdolabı', 'Refrigerators', 'buzdolabi', p.depth + 1, 0, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Fırın', 'Ovens', 'firin', p.depth + 1, 1, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Ocak', 'Hobs', 'ocak', p.depth + 1, 2, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Davlumbaz', 'Range Hoods', 'davlumbaz', p.depth + 1, 3, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Bulaşık Makinesi', 'Dishwashers', 'bulasik-makinesi', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Çamaşır Makinesi', 'Washing Machines', 'camasir-makinesi', p.depth + 1, 5, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Kurutma Makinesi', 'Tumble Dryers', 'kurutma-makinesi', p.depth + 1, 6, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Mikrodalga Fırın', 'Microwaves', 'mikrodalga', p.depth + 1, 7, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Su Sebili', 'Water Dispensers', 'su-sebili', p.depth + 1, 8, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'beyaz-esya' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
VALUES (gen_random_uuid()::text, NULL, 'İklimlendirme', 'Heating & Cooling', 'iklimlendirme', 0, 5, 'ACTIVE')
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Klima', 'Air Conditioners', 'klima', p.depth + 1, 0, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'iklimlendirme' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Petek', 'Radiators', 'petek', p.depth + 1, 1, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'iklimlendirme' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Kombi', 'Combi Boilers', 'kombi', p.depth + 1, 2, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'iklimlendirme' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Termosifon', 'Water Heaters', 'termosifon', p.depth + 1, 3, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'iklimlendirme' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Tavan Vantilatörü', 'Ceiling Fans', 'tavan-vantilatoru', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'iklimlendirme' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
VALUES (gen_random_uuid()::text, NULL, 'Banyo', 'Bathroom', 'banyo', 0, 6, 'ACTIVE')
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Lavabo Dolabı', 'Vanity Units', 'lavabo-dolabi', p.depth + 1, 0, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'banyo' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Aynalı Dolap', 'Mirror Cabinets', 'aynali-dolap', p.depth + 1, 1, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'banyo' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Klozet', 'Toilets', 'klozet', p.depth + 1, 2, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'banyo' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Duşakabin', 'Shower Enclosures', 'dusakabin', p.depth + 1, 3, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'banyo' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Havlupan', 'Towel Radiators', 'havlupan', p.depth + 1, 4, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'banyo' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Batarya', 'Faucets', 'batarya', p.depth + 1, 5, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'banyo' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
VALUES (gen_random_uuid()::text, NULL, 'Elektronik', 'Electronics', 'elektronik', 0, 7, 'ACTIVE')
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Televizyon', 'Televisions', 'televizyon', p.depth + 1, 0, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'elektronik' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "categories" ("id", "parent_id", "name", "name_en", "slug", "depth", "sort_order", "status")
SELECT gen_random_uuid()::text, p.id, 'Küvet', 'Bathtubs', 'kuvet', p.depth + 1, 6, 'ACTIVE'
FROM "categories" p WHERE p.slug = 'banyo' AND p.depth < 2
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)
ON CONFLICT ("slug") DO NOTHING;

UPDATE "categories" c SET "name_en" = v.name_en
FROM (VALUES
  ('yapi-elemanlari', 'Building Elements'),
  ('kapi', 'Doors'),
  ('pencere', 'Windows'),
  ('duvar-kagidi', 'Wallpaper'),
  ('perde', 'Curtains'),
  ('stor', 'Blinds'),
  ('kornis', 'Curtain Rods'),
  ('spot', 'Spotlights'),
  ('led-serit', 'LED Strips'),
  ('plafonyer', 'Ceiling Lights'),
  ('ray-spot', 'Track Lights'),
  ('set', 'Sets'),
  ('puf', 'Poufs'),
  ('tabure', 'Stools & Bar Stools'),
  ('tv-unitesi', 'TV Units'),
  ('konsol-dresuar', 'Sideboards & Consoles'),
  ('sifonyer', 'Chests of Drawers'),
  ('vitrin', 'Display Cabinets'),
  ('ayakkabilik-portmanto', 'Shoe Cabinets & Coat Racks'),
  ('calisma-odasi', 'Home Office'),
  ('calisma-masasi', 'Desks'),
  ('calisma-koltugu', 'Office Chairs'),
  ('cocuk-odasi', 'Kids'' Room'),
  ('cocuk-karyolasi', 'Kids'' Beds'),
  ('ranza', 'Bunk Beds'),
  ('besik', 'Cribs'),
  ('bitki', 'Plants'),
  ('beyaz-esya', 'Home Appliances'),
  ('buzdolabi', 'Refrigerators'),
  ('firin', 'Ovens'),
  ('ocak', 'Hobs'),
  ('davlumbaz', 'Range Hoods'),
  ('bulasik-makinesi', 'Dishwashers'),
  ('camasir-makinesi', 'Washing Machines'),
  ('kurutma-makinesi', 'Tumble Dryers'),
  ('mikrodalga', 'Microwaves'),
  ('su-sebili', 'Water Dispensers'),
  ('iklimlendirme', 'Heating & Cooling'),
  ('klima', 'Air Conditioners'),
  ('petek', 'Radiators'),
  ('kombi', 'Combi Boilers'),
  ('termosifon', 'Water Heaters'),
  ('tavan-vantilatoru', 'Ceiling Fans'),
  ('banyo', 'Bathroom'),
  ('lavabo-dolabi', 'Vanity Units'),
  ('aynali-dolap', 'Mirror Cabinets'),
  ('klozet', 'Toilets'),
  ('dusakabin', 'Shower Enclosures'),
  ('havlupan', 'Towel Radiators'),
  ('batarya', 'Faucets'),
  ('elektronik', 'Electronics'),
  ('televizyon', 'Televisions'),
  ('kuvet', 'Bathtubs')
) AS v(slug, name_en)
WHERE c.slug = v.slug AND c.name_en IS NULL;

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'buzdolabi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'bulasik-makinesi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'camasir-makinesi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'su-sebili'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR', 'WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'firin'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'SURFACE'::"AnchorType", 'NONE'::"FixtureType", ARRAY['SURFACE']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'ocak'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL', 'CEILING']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'davlumbaz'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR', 'SURFACE']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'kurutma-makinesi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'SURFACE'::"AnchorType", 'NONE'::"FixtureType", ARRAY['SURFACE', 'WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'mikrodalga'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL', 'CEILING', 'FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'klima'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'petek'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'kombi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'termosifon'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'havlupan'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'aynali-dolap'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'CEILING'::"AnchorType", 'NONE'::"FixtureType", ARRAY['CEILING']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'tavan-vantilatoru'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR', 'WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'lavabo-dolabi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR', 'WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'klozet'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'dusakabin'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'SURFACE'::"AnchorType", 'NONE'::"FixtureType", ARRAY['SURFACE', 'WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'batarya'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'CEILING'::"AnchorType", 'CHANDELIER'::"FixtureType", ARRAY['CEILING']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'plafonyer'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'CEILING'::"AnchorType", 'SPOT'::"FixtureType", ARRAY['CEILING']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'ray-spot'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'stor'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL', 'CEILING']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'kornis'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'WALL'::"AnchorType", 'NONE'::"FixtureType", ARRAY['WALL', 'SURFACE']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'televizyon'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR', 'SURFACE']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'bitki'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'puf'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'tabure'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'tv-unitesi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'konsol-dresuar'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'sifonyer'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'vitrin'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR', 'WALL']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'ayakkabilik-portmanto'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'calisma-masasi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'calisma-koltugu'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'cocuk-karyolasi'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'ranza'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'besik'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);

INSERT INTO "category_placement_rules" ("category_id", "default_anchor", "default_fixture", "allowed_anchors", "updated_at")
SELECT c.id, 'FLOOR'::"AnchorType", 'NONE'::"FixtureType", ARRAY['FLOOR']::"AnchorType"[], now()
FROM "categories" c WHERE c.slug = 'kuvet'
  AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "category_placement_rules" r WHERE r.category_id = c.id);
