-- CV2-16e0b (spec docs/tasks/catalog/CV2-16e0-product-params-stretch.md section 2.2): the stretch spec of an OBJECT product.
-- Additive and forward-only: two enums and one table; no existing column, row or trigger is changed. Data is written only by
-- the vendor/admin API (flag ITEM_PARAMS_ENABLED) and, from 16e0f, the importer; never by this migration.
-- Reviewed rollback: prisma/rollbacks/20261107200000_product_param_specs.sql (refuses while rows exist).
-- The CHECKs are a floor; the zod schema (ProductParamSpecSchema, scene-schema) is the rule.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- CreateEnum
CREATE TYPE "ParamPriceUnit" AS ENUM ('PIECE', 'METRE', 'M2', 'SLICE');

-- CreateEnum
CREATE TYPE "ParamHostKind" AS ENUM ('RAIL', 'OPENING', 'WALL');

-- CreateTable
CREATE TABLE "product_param_specs" (
    "product_id" TEXT NOT NULL,
    "axes" JSONB NOT NULL,
    "open_enabled" BOOLEAN NOT NULL DEFAULT false,
    "price_unit" "ParamPriceUnit" NOT NULL DEFAULT 'PIECE',
    "base_price" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "min_billable" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "host_kinds" "ParamHostKind"[],
    "kit" JSONB,
    "max_slices" INTEGER NOT NULL DEFAULT 64,
    "revision" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "product_param_specs_pkey" PRIMARY KEY ("product_id")
);

-- AddForeignKey
ALTER TABLE "product_param_specs" ADD CONSTRAINT "product_param_specs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Shape of the one axis (spec 2.2: 0 < min <= default <= max, step > 0, (max - min) a multiple of step). One CASE, so the
-- numeric casts only run once the JSON shape is known to be right (CHECK evaluation order is not specified).
ALTER TABLE "product_param_specs"
  ADD CONSTRAINT "param_spec_axes_shape" CHECK (
    CASE WHEN jsonb_typeof("axes") = 'array' AND jsonb_array_length("axes") = 1 AND jsonb_typeof("axes"->0) = 'object'
          AND "axes"->0->>'axis' IN ('width', 'depth', 'height') AND "axes"->0->>'mode' IN ('SCALE', 'REPEAT')
          AND jsonb_typeof("axes"->0->'min') = 'number' AND jsonb_typeof("axes"->0->'max') = 'number'
          AND jsonb_typeof("axes"->0->'step') = 'number' AND jsonb_typeof("axes"->0->'default') = 'number'
    THEN ("axes"->0->>'min')::float8 > 0
         AND ("axes"->0->>'min')::float8 <= ("axes"->0->>'default')::float8
         AND ("axes"->0->>'default')::float8 <= ("axes"->0->>'max')::float8
         AND ("axes"->0->>'step')::float8 > 0
         AND abs((("axes"->0->>'max')::float8 - ("axes"->0->>'min')::float8) / ("axes"->0->>'step')::float8
                 - round((("axes"->0->>'max')::float8 - ("axes"->0->>'min')::float8) / ("axes"->0->>'step')::float8))
             * ("axes"->0->>'step')::float8 <= 0.000001
         AND abs((("axes"->0->>'default')::float8 - ("axes"->0->>'min')::float8) / ("axes"->0->>'step')::float8
                 - round((("axes"->0->>'default')::float8 - ("axes"->0->>'min')::float8) / ("axes"->0->>'step')::float8))
             * ("axes"->0->>'step')::float8 <= 0.000001
         AND ("axes"->0->>'max')::float8 <= CASE "axes"->0->>'axis' WHEN 'width' THEN 12 ELSE 4 END
    ELSE false END),
  ADD CONSTRAINT "param_spec_pricing" CHECK (
    "base_price" >= 0 AND "base_price" <> 'NaN'::numeric
    AND "min_billable" >= 0 AND "min_billable" < 'Infinity'::float8
    AND ("price_unit" <> 'SLICE'::"ParamPriceUnit" OR "axes"->0->>'mode' = 'REPEAT')),
  ADD CONSTRAINT "param_spec_limits" CHECK (
    "max_slices" BETWEEN 1 AND 128 AND "revision" >= 1
    AND cardinality("host_kinds") <= 3 AND array_position("host_kinds", NULL) IS NULL),
  ADD CONSTRAINT "param_spec_kit_shape" CHECK ("kit" IS NULL OR jsonb_typeof("kit") = 'object');

-- OBJECT products only (like the opening spec): a SURFACE has no stretch.
CREATE TRIGGER "product_param_spec_object_only_ins" BEFORE INSERT ON "product_param_specs" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('product_param_spec_object_only');
CREATE TRIGGER "product_param_spec_object_only_upd" BEFORE UPDATE OF "product_id" ON "product_param_specs" FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id") EXECUTE FUNCTION "require_object_product_parent"('product_param_spec_object_only');

-- revision is bumped here on any change to what the spec means (never taken from the client), and the product's content
-- version moves with it so the moderation queue and caches see a price or range change.
CREATE FUNCTION "param_spec_revision_bump"() RETURNS trigger AS $$
BEGIN
  IF (NEW.axes, NEW.open_enabled, NEW.price_unit, NEW.base_price, NEW.min_billable, NEW.host_kinds, NEW.kit, NEW.max_slices)
     IS DISTINCT FROM
     (OLD.axes, OLD.open_enabled, OLD.price_unit, OLD.base_price, OLD.min_billable, OLD.host_kinds, OLD.kit, OLD.max_slices) THEN
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "param_spec_revision_bump_trg" BEFORE UPDATE ON "product_param_specs" FOR EACH ROW EXECUTE FUNCTION "param_spec_revision_bump"();

CREATE FUNCTION "param_spec_content_touch"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.revision IS DISTINCT FROM OLD.revision THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "param_spec_content_touch_trg" AFTER INSERT OR UPDATE ON "product_param_specs" FOR EACH ROW EXECUTE FUNCTION "param_spec_content_touch"();
