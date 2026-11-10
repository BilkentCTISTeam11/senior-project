-- CV2-16g1b-1a-i (spec docs/tasks/catalog/CV2-16g1b-sliding-doors.md rev 2, section 2.1 and section 9 item 6): the nullable
-- `slide_mode` column of product_opening_specs (SURFACE = barn on a wall rail, POCKET = into the wall, IN_FRAME = sliding unit).
-- Additive and plumbing only: nothing reads the column yet, so no product, row or editor behaviour changes. Existing rows keep
-- NULL, which behaves exactly as before (= IN_FRAME clearance). The column is written by the importer only: vendors never send it
-- (the vendor DTO refuses the field).
-- `clear_width`/`clear_height` change meaning for SURFACE only: they are the HOLE the leaf overhangs (read only through the engine's
-- `openingHoleOf`); for every other row they stay "display and sort only". The CHECK below makes the hole present for SURFACE.
--
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; an operator runs them in one transaction); it loses the
-- slide_mode values and nothing else (the trigger function goes back to the 7-column body of 20261107140000_opening_spec_dimensions):
--| CREATE OR REPLACE FUNCTION "opening_spec_content_touch"() RETURNS trigger AS $$ BEGIN IF (NEW.opening_type, NEW.operation, NEW.clear_width, NEW.clear_height, NEW.sill_height, NEW.slide_depth, NEW.stack_hint) IS DISTINCT FROM (OLD.opening_type, OLD.operation, OLD.clear_width, OLD.clear_height, OLD.sill_height, OLD.slide_depth, OLD.stack_hint) THEN UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id"; END IF; RETURN NULL; END; $$ LANGUAGE plpgsql;
--| ALTER TABLE "product_opening_specs" DROP CONSTRAINT "opening_spec_slide_mode_sliding_only", DROP CONSTRAINT "opening_spec_surface_hole";
--| ALTER TABLE "product_opening_specs" DROP COLUMN "slide_mode";
--| DROP TYPE "OpeningSlideMode";
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261109120000_opening_slide_mode';
SET LOCAL lock_timeout = '10s';   -- house pattern (20261107140000_opening_spec_dimensions)

-- CreateEnum
CREATE TYPE "OpeningSlideMode" AS ENUM ('SURFACE', 'POCKET', 'IN_FRAME');

ALTER TABLE "product_opening_specs" ADD COLUMN "slide_mode" "OpeningSlideMode";

ALTER TABLE "product_opening_specs"
  -- Like slide_depth and stack_hint: a mode only means something for a SLIDING operation.
  ADD CONSTRAINT "opening_spec_slide_mode_sliding_only" CHECK ("slide_mode" IS NULL OR "operation" = 'SLIDING'::"OpeningOperation"),
  -- A SURFACE (barn) leaf overhangs its hole, so the hole size (clear_width/clear_height) must be stored.
  ADD CONSTRAINT "opening_spec_surface_hole" CHECK ("slide_mode" IS DISTINCT FROM 'SURFACE'::"OpeningSlideMode" OR ("clear_width" IS NOT NULL AND "clear_height" IS NOT NULL));

-- A changed spec is a changed product (moderation and cache keys see it): the trigger now also watches slide_mode.
CREATE OR REPLACE FUNCTION "opening_spec_content_touch"() RETURNS trigger AS $$
BEGIN
  IF (NEW.opening_type, NEW.operation, NEW.clear_width, NEW.clear_height, NEW.sill_height, NEW.slide_depth, NEW.stack_hint, NEW.slide_mode)
     IS DISTINCT FROM
     (OLD.opening_type, OLD.operation, OLD.clear_width, OLD.clear_height, OLD.sill_height, OLD.slide_depth, OLD.stack_hint, OLD.slide_mode) THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
