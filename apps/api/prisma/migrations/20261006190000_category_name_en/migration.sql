-- Categories are platform taxonomy, so they carry an English name next to the Turkish one (NFR-LOC-01).
-- Product, vendor and review texts stay in the language they were written in.
ALTER TABLE "categories" ADD COLUMN "name_en" TEXT;

UPDATE "categories" AS c SET "name_en" = v.name_en
  FROM (VALUES
    ('mobilya', 'Furniture'),
    ('aydinlatma', 'Lighting'),
    ('dekorasyon', 'Decoration'),
    ('yapi-elemanlari', 'Building Elements'),
    ('avize-sarkit', 'Chandeliers & Pendants'),
    ('hali', 'Rugs'),
    ('kapi', 'Doors'),
    ('ayna', 'Mirrors'),
    ('lambader', 'Floor Lamps'),
    ('oturma-grubu', 'Seating'),
    ('pencere', 'Windows'),
    ('duvar-kagidi', 'Wallpaper'),
    ('masa-lambasi', 'Table Lamps'),
    ('tablo', 'Wall Art'),
    ('yatak-odasi', 'Bedroom'),
    ('duvar-aplik', 'Wall Lights'),
    ('masa-sandalye', 'Tables & Chairs'),
    ('perde', 'Curtains'),
    ('depolama', 'Storage'),
    ('spot', 'Spotlights'),
    ('led-serit', 'LED Strips'),
    ('set', 'Sets'),
    ('kanepe', 'Sofas'),
    ('kitaplik', 'Bookcases'),
    ('yatak', 'Beds'),
    ('yemek-masasi', 'Dining Tables'),
    ('koltuk', 'Armchairs'),
    ('komodin', 'Nightstands'),
    ('sandalye', 'Chairs'),
    ('berjer', 'Lounge Chairs'),
    ('gardirop', 'Wardrobes'),
    ('sehpa', 'Coffee Tables')
  ) AS v(slug, name_en)
 WHERE c.slug = v.slug;
