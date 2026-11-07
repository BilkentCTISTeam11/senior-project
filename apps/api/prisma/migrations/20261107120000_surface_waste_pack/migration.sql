-- CV2-18: waste allowance ("fire payi") override and pack size of M2 surface finishes. Additive and nullable.
-- Inverse: restore the 11-column surface_spec_content_touch function, then DROP the three constraints and two columns.
ALTER TABLE "product_surface_specs" ADD COLUMN "waste_pct" DOUBLE PRECISION, ADD COLUMN "pack_m2" DOUBLE PRECISION;

ALTER TABLE "product_surface_specs"
  ADD CONSTRAINT "surface_spec_waste_range" CHECK ("waste_pct" IS NULL OR "waste_pct" BETWEEN 0 AND 30),
  ADD CONSTRAINT "surface_spec_pack_range" CHECK ("pack_m2" IS NULL
    OR ("pack_m2" BETWEEN 0.1 AND 50 AND "pack_m2" = round("pack_m2"::numeric, 2)::double precision)),
  ADD CONSTRAINT "surface_spec_waste_pack_m2_only" CHECK ("price_unit" = 'M2'::"SurfacePriceUnit"
    OR ("waste_pct" IS NULL AND "pack_m2" IS NULL));

-- The trigger compares an explicit column tuple: a change to only the new columns must bump content_version too.
-- The trigger itself (AFTER UPDATE, no column list) keeps pointing at this function.
CREATE OR REPLACE FUNCTION "surface_spec_content_touch"() RETURNS trigger AS $$
BEGIN
  IF (NEW.targets, NEW.price_unit, NEW.repeat_width, NEW.repeat_height, NEW.color_map_url, NEW.normal_map_url, NEW.roughness_map_url, NEW.paint_hex, NEW.paint_code, NEW.coverage_m2_per_litre, NEW.coats, NEW.waste_pct, NEW.pack_m2)
     IS DISTINCT FROM
     (OLD.targets, OLD.price_unit, OLD.repeat_width, OLD.repeat_height, OLD.color_map_url, OLD.normal_map_url, OLD.roughness_map_url, OLD.paint_hex, OLD.paint_code, OLD.coverage_m2_per_litre, OLD.coats, OLD.waste_pct, OLD.pack_m2) THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
