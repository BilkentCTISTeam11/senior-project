-- CV2-21 step 21a0 (spec docs/tasks/catalog/CV2-21-layered-curtain-rods.md rev 6, section 3.5): "perde turu". A new 1:1 spec table
-- `product_curtain_specs` (product_id PK, FK cascade) holds the type of a `perde` OBJECT: SHEER (Tul), DRAPE (Fon), BLACKOUT (Karartma).
-- NOT NULL: "no type" is the absence of a row. The category is not a DB CHECK (a cross-table CHECK is impossible and a category trigger would
-- fight the category-move flow); the API enforces it and a stale row on a product that left `perde` is harmless (never exposed).
--
-- Order inside this migration (spec section 3.5):
--   1. the OBJECT-only guard triggers (shared `require_object_product_parent`, like product_param_specs), so the backfill is checked too;
--   2. the frozen backfill of the 33 live G3a curtains by `catalog_source_models.model_key` (15 SHEER / 18 DRAPE; the literals equal
--      packages/catalog-manifest/src/curtain-types-g3a.ts, asserted by a test), then the 0-or-33 guard;
--   3. the content-touch trigger, created AFTER the backfill so the backfill does not bump `content_version` (33 reviewed products would
--      otherwise return to the admin review queue, moderated_version < content_version).
--
-- O6, why the 0/33 guard: a partial typing on live would silently leave curtains untyped. A fresh, CI or e2e database has no G3a rows
-- (0 rows, passes); a database where the G3a import has run gets exactly 33. Anything else aborts the migration. Who it hits: dev and other
-- worktree databases with a PARTIAL G3a import (e.g. a canary only, 1 row). Their fix: roll the partial import back (the importer's
-- rollback) or finish it, before `migrate deploy`. THE GUARD IS A TRIPWIRE, NOT THE GATE: the real gate is the rehearsal on a restored live
-- copy (live rollout step 3), which must show exactly 33 before the owner go.
--
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; an operator runs them in one transaction); it loses only the types:
--| DROP TRIGGER "curtain_spec_content_touch_trg" ON "product_curtain_specs";
--| DROP FUNCTION "curtain_spec_content_touch"();
--| DROP TABLE "product_curtain_specs";
--| DROP TYPE "CurtainType";
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261110140000_product_curtain_type';
SET LOCAL lock_timeout = '10s';   -- house pattern (20261109120000_opening_slide_mode)

-- CreateEnum
CREATE TYPE "CurtainType" AS ENUM ('SHEER', 'DRAPE', 'BLACKOUT');

-- CreateTable
CREATE TABLE "product_curtain_specs" (
    "product_id" TEXT NOT NULL,
    "curtain_type" "CurtainType" NOT NULL,

    CONSTRAINT "product_curtain_specs_pkey" PRIMARY KEY ("product_id")
);

-- AddForeignKey
ALTER TABLE "product_curtain_specs" ADD CONSTRAINT "product_curtain_specs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- OBJECT products only (R6): a SURFACE has no curtain type. Created BEFORE the backfill.
CREATE TRIGGER "product_curtain_spec_object_only_ins" BEFORE INSERT ON "product_curtain_specs" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('product_curtain_spec_object_only');
CREATE TRIGGER "product_curtain_spec_object_only_upd" BEFORE UPDATE OF "product_id" ON "product_curtain_specs" FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id") EXECUTE FUNCTION "require_object_product_parent"('product_curtain_spec_object_only');

-- Frozen backfill of the 33 live G3a curtains (literals generated from the frozen sources opening-sources-g3a.json sha 7ea442da...,
-- identity `renoda-fixture:model:<asset id>`; santuk-tul, kruse-tul = SHEER; keten-fon, kadife-fon = DRAPE). No content_version change:
-- the content-touch trigger does not exist yet.
INSERT INTO "product_curtain_specs" ("product_id", "curtain_type")
SELECT m."product_id", v.t::"CurtainType"
  FROM (VALUES
    ('renoda-fixture:model:perde-kadife-fon-bordo-140', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-bordo-200', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-bordo-280', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-gri-140', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-gri-200', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-gri-280', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-zumrut-140', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-zumrut-200', 'DRAPE'),
    ('renoda-fixture:model:perde-kadife-fon-zumrut-280', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-acik-gri-140', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-acik-gri-200', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-acik-gri-280', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-antrasit-140', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-antrasit-200', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-antrasit-280', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-bej-140', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-bej-200', 'DRAPE'),
    ('renoda-fixture:model:perde-keten-fon-bej-280', 'DRAPE'),
    ('renoda-fixture:model:perde-kruse-tul-beyaz-140', 'SHEER'),
    ('renoda-fixture:model:perde-kruse-tul-beyaz-200', 'SHEER'),
    ('renoda-fixture:model:perde-kruse-tul-beyaz-280', 'SHEER'),
    ('renoda-fixture:model:perde-kruse-tul-ekru-140', 'SHEER'),
    ('renoda-fixture:model:perde-kruse-tul-ekru-200', 'SHEER'),
    ('renoda-fixture:model:perde-kruse-tul-ekru-280', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-beyaz-140', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-beyaz-200', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-beyaz-280', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-ekru-140', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-ekru-200', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-ekru-280', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-krem-140', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-krem-200', 'SHEER'),
    ('renoda-fixture:model:perde-santuk-tul-krem-280', 'SHEER')
  ) AS v(k, t)
  JOIN "catalog_source_models" m ON m."model_key" = v.k AND m."category_slug" = 'perde'
ON CONFLICT ("product_id") DO NOTHING;
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM "product_curtain_specs";
  IF n NOT IN (0, 33) THEN
    RAISE EXCEPTION 'CV2-21 curtain backfill: expected 0 or 33 rows, got %', n;
  END IF;
END $$;

-- A changed type is a changed product (moderation and cache keys see it). INSERT and UPDATE only, no DELETE (the precedent of
-- param_spec_content_touch_trg): a cascade delete from a gone product must not touch it; removing a type through the API is the one
-- intentional delete and the API bumps the content version itself in the same transaction. A same-value UPDATE does not bump.
CREATE FUNCTION "curtain_spec_content_touch"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.curtain_type IS DISTINCT FROM OLD.curtain_type THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "curtain_spec_content_touch_trg" AFTER INSERT OR UPDATE ON "product_curtain_specs" FOR EACH ROW EXECUTE FUNCTION "curtain_spec_content_touch"();
