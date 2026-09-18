-- ─────────────────────────────────────────────────────────────────────────────
-- Turkish-tolerant full-text search (FR-CAT-04) and PostGIS store geometry (FR-MAP-04).
-- Hand-written; Prisma applies it like any other migration.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Character folding. Postgres' stock unaccent rules cover ş/ğ/ç/ö/ü but have
--    NO rule for dotless ı (U+0131) / dotted İ (U+0130), so "kirmizi" would never
--    match "kırmızı". A pure-SQL immutable function avoids shipping a custom
--    unaccent rules file to the database host. Folding is applied identically to
--    documents and queries, so the Turkish snowball stemmer sees consistent input.
CREATE OR REPLACE FUNCTION tr_fold(input text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$
  SELECT lower(
    translate(
      input,
      'ıİşŞğĞçÇöÖüÜâÂîÎûÛ',
      'iisSgGcCoOuUaAiIuU'
    )
  );
$$;

-- 2. Search configuration: Turkish stemmer over folded text.
CREATE TEXT SEARCH CONFIGURATION keyif_turkish ( COPY = turkish );

-- 3. Query helper used by the API: tr_fold + websearch_to_tsquery.
CREATE OR REPLACE FUNCTION keyif_search_query(q text) RETURNS tsquery
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$
  SELECT websearch_to_tsquery('keyif_turkish', tr_fold(q));
$$;

-- 4. Product search vector, weighted: name (A), vendor + category (B), materials/colours/style (C), description (D).
CREATE OR REPLACE FUNCTION products_search_vector_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_vendor   text;
  v_category text;
BEGIN
  SELECT company_name INTO v_vendor FROM vendor_profiles WHERE id = NEW.vendor_id;
  SELECT name INTO v_category FROM categories WHERE id = NEW.category_id;

  NEW."searchVector" :=
      setweight(to_tsvector('keyif_turkish', tr_fold(coalesce(NEW.name, ''))), 'A')
   || setweight(to_tsvector('keyif_turkish', tr_fold(coalesce(v_vendor, '') || ' ' || coalesce(v_category, ''))), 'B')
   || setweight(to_tsvector('keyif_turkish', tr_fold(
        array_to_string(coalesce(NEW.materials, '{}'), ' ') || ' ' ||
        array_to_string(coalesce(NEW.colours, '{}'), ' ') || ' ' ||
        array_to_string(coalesce(NEW.style_tags, '{}'), ' '))), 'C')
   || setweight(to_tsvector('keyif_turkish', tr_fold(coalesce(NEW.description, ''))), 'D');
  RETURN NEW;
END;
$$;

CREATE TRIGGER products_search_vector_trg
  BEFORE INSERT OR UPDATE OF name, description, materials, colours, style_tags, vendor_id, category_id
  ON products
  FOR EACH ROW EXECUTE FUNCTION products_search_vector_refresh();

-- Renaming a vendor or category must re-index its products.
CREATE OR REPLACE FUNCTION products_reindex_by_vendor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.company_name IS DISTINCT FROM OLD.company_name THEN
    UPDATE products SET name = name WHERE vendor_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER vendor_profiles_reindex_products_trg
  AFTER UPDATE OF company_name ON vendor_profiles
  FOR EACH ROW EXECUTE FUNCTION products_reindex_by_vendor();

CREATE OR REPLACE FUNCTION products_reindex_by_category() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE products SET name = name WHERE category_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER categories_reindex_products_trg
  AFTER UPDATE OF name ON categories
  FOR EACH ROW EXECUTE FUNCTION products_reindex_by_category();

-- 5. Indexes: GIN for the tsvector, trigram on folded name for typo tolerance / prefix.
CREATE INDEX products_search_vector_idx ON products USING GIN ("searchVector");
CREATE INDEX products_name_trgm_idx ON products USING GIN (tr_fold(name) gin_trgm_ops);

-- 6. Store location geography kept in sync from lat/lng; GiST index for radius queries.
CREATE OR REPLACE FUNCTION store_locations_geom_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.latitude IS NULL OR NEW.longitude IS NULL THEN
    NEW.geom := NULL;
  ELSE
    NEW.geom := ST_SetSRID(ST_MakePoint(NEW.longitude, NEW.latitude), 4326)::geography;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER store_locations_geom_trg
  BEFORE INSERT OR UPDATE OF latitude, longitude ON store_locations
  FOR EACH ROW EXECUTE FUNCTION store_locations_geom_refresh();

CREATE INDEX store_locations_geom_idx ON store_locations USING GIST (geom);
