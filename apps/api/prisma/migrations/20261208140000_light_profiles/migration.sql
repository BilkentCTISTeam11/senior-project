-- S7-02 (Işık-2): Light profile catalogue (`light_profiles`, `light_type_profiles`) and per-product lighting spec (`product_light_specs`).
-- Spec: docs/tasks/S7-02-light-profiles.md
--
-- INVERSE (run in one transaction if rolling back):
--| DROP TRIGGER "light_spec_content_touch_trg" ON "product_light_specs";
--| DROP FUNCTION "light_spec_content_touch"();
--| DROP TRIGGER "product_light_spec_object_only_ins" ON "product_light_specs";
--| DROP TRIGGER "product_light_spec_object_only_upd" ON "product_light_specs";
--| DROP TABLE "product_light_specs";
--| DROP TABLE "light_type_profiles";
--| DROP TABLE "light_profiles";
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261208140000_light_profiles';

SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "light_profiles" (
    "id" TEXT NOT NULL,
    "name_tr" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "ies_key" TEXT NOT NULL,
    "ies_url" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "symmetric" BOOLEAN NOT NULL DEFAULT true,
    "lumens" INTEGER NOT NULL,
    "cct" INTEGER NOT NULL,
    "licence" TEXT NOT NULL,
    "source_url" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "light_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "light_profiles_lumens_range" CHECK ("lumens" >= 10 AND "lumens" <= 100000),
    CONSTRAINT "light_profiles_cct_range" CHECK ("cct" >= 2000 AND "cct" <= 6500)
);

-- CreateTable
CREATE TABLE "light_type_profiles" (
    "light_type" TEXT NOT NULL,
    "profile_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "light_type_profiles_pkey" PRIMARY KEY ("light_type","profile_id")
);

-- CreateTable
CREATE TABLE "product_light_specs" (
    "product_id" TEXT NOT NULL,
    "light_type" TEXT,
    "profile_id" TEXT,
    "lumens" INTEGER,
    "cct" INTEGER,
    "custom_ies_key" TEXT,
    "custom_ies_url" TEXT,
    "custom_ies_filename" TEXT,
    "custom_ies_sha256" TEXT,
    "custom_ies_source_url" TEXT,
    "custom_ies_licence_terms" TEXT,
    "custom_ies_uploaded_at" TIMESTAMP(3),

    CONSTRAINT "product_light_specs_pkey" PRIMARY KEY ("product_id"),
    CONSTRAINT "product_light_specs_lumens_range" CHECK ("lumens" IS NULL OR ("lumens" >= 10 AND "lumens" <= 100000)),
    CONSTRAINT "product_light_specs_cct_range" CHECK ("cct" IS NULL OR ("cct" >= 2000 AND "cct" <= 6500)),
    CONSTRAINT "product_light_specs_custom_ies_complete" CHECK (
        ("custom_ies_url" IS NULL AND "custom_ies_key" IS NULL AND "custom_ies_sha256" IS NULL AND "custom_ies_filename" IS NULL AND "custom_ies_source_url" IS NULL AND "custom_ies_licence_terms" IS NULL AND "custom_ies_uploaded_at" IS NULL)
        OR
        ("custom_ies_url" IS NOT NULL AND "custom_ies_key" IS NOT NULL AND "custom_ies_sha256" IS NOT NULL AND "custom_ies_filename" IS NOT NULL AND "custom_ies_uploaded_at" IS NOT NULL AND length(trim(coalesce("custom_ies_source_url", ''))) > 0 AND length(trim(coalesce("custom_ies_licence_terms", ''))) > 0)
    )
);

-- CreateIndex
CREATE INDEX "light_type_profiles_light_type_sort_order_idx" ON "light_type_profiles"("light_type", "sort_order");

-- AddForeignKey
ALTER TABLE "light_type_profiles" ADD CONSTRAINT "light_type_profiles_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "light_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_light_specs" ADD CONSTRAINT "product_light_specs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_light_specs" ADD CONSTRAINT "product_light_specs_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "light_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- OBJECT products only (shared trigger function from 20261107200000_product_param_specs)
CREATE TRIGGER "product_light_spec_object_only_ins" BEFORE INSERT ON "product_light_specs" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('product_light_spec_object_only');
CREATE TRIGGER "product_light_spec_object_only_upd" BEFORE UPDATE OF "product_id" ON "product_light_specs" FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id") EXECUTE FUNCTION "require_object_product_parent"('product_light_spec_object_only');

-- Content-version bump on INSERT or meaningful UPDATE (no DELETE trigger; API bumps manually on intentional row DELETE).
CREATE FUNCTION "light_spec_content_touch"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR NEW."light_type" IS DISTINCT FROM OLD."light_type"
     OR NEW."profile_id" IS DISTINCT FROM OLD."profile_id"
     OR NEW."lumens" IS DISTINCT FROM OLD."lumens"
     OR NEW."cct" IS DISTINCT FROM OLD."cct"
     OR NEW."custom_ies_key" IS DISTINCT FROM OLD."custom_ies_key"
     OR NEW."custom_ies_url" IS DISTINCT FROM OLD."custom_ies_url"
     OR NEW."custom_ies_filename" IS DISTINCT FROM OLD."custom_ies_filename"
     OR NEW."custom_ies_sha256" IS DISTINCT FROM OLD."custom_ies_sha256"
     OR NEW."custom_ies_source_url" IS DISTINCT FROM OLD."custom_ies_source_url"
     OR NEW."custom_ies_licence_terms" IS DISTINCT FROM OLD."custom_ies_licence_terms"
  THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "light_spec_content_touch_trg" AFTER INSERT OR UPDATE ON "product_light_specs" FOR EACH ROW EXECUTE FUNCTION "light_spec_content_touch"();
