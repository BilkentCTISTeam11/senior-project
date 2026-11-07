-- CV2-16d0a (spec docs/tasks/catalog/CV2-16d0-openings-rebase.md §2.1): five nullable columns on product_opening_specs.
-- Additive: no existing row, constraint or trigger is touched; existing rows keep all five NULL and behave exactly as before.
-- clear_width/clear_height: nominal clear passage (display and sort only); sill_height: the sill the product is meant for
-- (DOOR rows 0 or NULL); slide_depth and stack_hint: SLIDING only. `clear_* <= outer` cannot be a CHECK (it would read products)
-- and is enforced by the vendor DTO and the importer gate.
--
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; an operator runs them in one transaction); it loses the
-- five columns' values and nothing else:
--| DROP TRIGGER "opening_spec_content_touch_trg" ON "product_opening_specs"; DROP FUNCTION "opening_spec_content_touch"();
--| ALTER TABLE "product_opening_specs" DROP CONSTRAINT "opening_spec_ranges", DROP CONSTRAINT "opening_spec_door_sill", DROP CONSTRAINT "opening_spec_sliding_only", DROP CONSTRAINT "opening_spec_stack_hint";
--| ALTER TABLE "product_opening_specs" DROP COLUMN "clear_width", DROP COLUMN "clear_height", DROP COLUMN "sill_height", DROP COLUMN "slide_depth", DROP COLUMN "stack_hint";
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261107140000_opening_spec_dimensions';
SET LOCAL lock_timeout = '10s';   -- house pattern (20261102130000_catalog_surface_provenance)

ALTER TABLE "product_opening_specs"
  ADD COLUMN "clear_width" DOUBLE PRECISION,
  ADD COLUMN "clear_height" DOUBLE PRECISION,
  ADD COLUMN "sill_height" DOUBLE PRECISION,
  ADD COLUMN "slide_depth" DOUBLE PRECISION,
  ADD COLUMN "stack_hint" TEXT;

ALTER TABLE "product_opening_specs"
  ADD CONSTRAINT "opening_spec_ranges" CHECK (
    ("clear_width" IS NULL OR ("clear_width" > 0 AND "clear_width" < 'Infinity'::float8))
    AND ("clear_height" IS NULL OR ("clear_height" > 0 AND "clear_height" < 'Infinity'::float8))
    AND ("sill_height" IS NULL OR ("sill_height" >= 0 AND "sill_height" < 'Infinity'::float8))
    AND ("slide_depth" IS NULL OR ("slide_depth" > 0 AND "slide_depth" <= 0.30))
  ),
  ADD CONSTRAINT "opening_spec_door_sill" CHECK ("opening_type" <> 'DOOR'::"OpeningProductType" OR "sill_height" IS NULL OR "sill_height" = 0),
  ADD CONSTRAINT "opening_spec_sliding_only" CHECK ("operation" = 'SLIDING'::"OpeningOperation" OR ("slide_depth" IS NULL AND "stack_hint" IS NULL)),
  ADD CONSTRAINT "opening_spec_stack_hint" CHECK ("stack_hint" IS NULL OR "stack_hint" IN ('LEFT', 'RIGHT'));

-- A changed spec is a changed product (as surface_spec_content_touch does for surface specs): moderation and cache keys see it.
CREATE FUNCTION "opening_spec_content_touch"() RETURNS trigger AS $$
BEGIN
  IF (NEW.opening_type, NEW.operation, NEW.clear_width, NEW.clear_height, NEW.sill_height, NEW.slide_depth, NEW.stack_hint)
     IS DISTINCT FROM
     (OLD.opening_type, OLD.operation, OLD.clear_width, OLD.clear_height, OLD.sill_height, OLD.slide_depth, OLD.stack_hint) THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "opening_spec_content_touch_trg" AFTER UPDATE ON "product_opening_specs" FOR EACH ROW EXECUTE FUNCTION "opening_spec_content_touch"();
