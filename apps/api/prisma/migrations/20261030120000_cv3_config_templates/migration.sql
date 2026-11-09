-- CV3-01b: configurable templates (lines, 1:1 template products, immutable revisions) and the platform line owner.
-- Forward-only. Four new tables and five enums; NO existing column or row is changed. The only change to existing tables
-- is a set of triggers: products (template/leaf consistency at commit) and vendor_profiles (a platform owner stays
-- SUSPENDED). Data is written only by the admin API (apps/api/src/config-lines), never by this migration.
-- Reviewed rollback: prisma/rollbacks/20261030120000_cv3_config_templates.sql (hides the template products first).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- CreateEnum
CREATE TYPE "PlatformVendorPurpose" AS ENUM ('CONFIG_LINE');

-- CreateEnum
CREATE TYPE "ConfigLineOwnerKind" AS ENUM ('PLATFORM', 'VENDOR');

-- CreateEnum
CREATE TYPE "ConfigLineKind" AS ENUM ('KITCHEN', 'STORAGE');

-- CreateEnum
CREATE TYPE "ConfigLineStatus" AS ENUM ('DRAFT', 'ACTIVE', 'HIDDEN');

-- CreateEnum
CREATE TYPE "ConfigModuleType" AS ENUM ('BASE', 'BASE_SINK', 'BASE_DRAWER', 'BASE_CORNER_L', 'BASE_CORNER_BLIND', 'WALL', 'WALL_CORNER', 'TALL', 'TALL_APPLIANCE', 'FILLER', 'END_PANEL');

-- CreateTable
CREATE TABLE "platform_vendors" (
    "vendor_id" TEXT NOT NULL,
    "purpose" "PlatformVendorPurpose" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_vendors_pkey" PRIMARY KEY ("vendor_id")
);

-- CreateTable
CREATE TABLE "config_lines" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "owner_vendor_id" TEXT NOT NULL,
    "owner_kind" "ConfigLineOwnerKind" NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ConfigLineKind" NOT NULL,
    "status" "ConfigLineStatus" NOT NULL DEFAULT 'DRAFT',
    "carcass_defaults" JSONB NOT NULL,
    "options" JSONB NOT NULL,
    "content_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "config_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_config_templates" (
    "product_id" TEXT NOT NULL,
    "line_id" TEXT NOT NULL,
    "module_type" "ConfigModuleType" NOT NULL,
    "current_rev" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_config_templates_pkey" PRIMARY KEY ("product_id")
);

-- CreateTable
CREATE TABLE "product_config_template_revs" (
    "product_id" TEXT NOT NULL,
    "rev" INTEGER NOT NULL,
    "payload_version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_config_template_revs_pkey" PRIMARY KEY ("product_id","rev")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_vendors_purpose_key" ON "platform_vendors"("purpose");

-- CreateIndex
CREATE UNIQUE INDEX "config_lines_slug_key" ON "config_lines"("slug");

-- CreateIndex
CREATE INDEX "config_lines_owner_vendor_id_idx" ON "config_lines"("owner_vendor_id");

-- CreateIndex
CREATE INDEX "product_config_templates_line_id_idx" ON "product_config_templates"("line_id");

-- AddForeignKey
ALTER TABLE "platform_vendors" ADD CONSTRAINT "platform_vendors_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "config_lines" ADD CONSTRAINT "config_lines_owner_vendor_id_fkey" FOREIGN KEY ("owner_vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_config_templates" ADD CONSTRAINT "product_config_templates_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_config_templates" ADD CONSTRAINT "product_config_templates_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "config_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_config_templates" ADD CONSTRAINT "product_config_templates_product_id_current_rev_fkey" FOREIGN KEY ("product_id", "current_rev") REFERENCES "product_config_template_revs"("product_id", "rev") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "product_config_template_revs" ADD CONSTRAINT "product_config_template_revs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Value rules (stable names; test/run-migration-chain.cjs S3 exercises each guard).
ALTER TABLE "config_lines"
  ADD CONSTRAINT "config_lines_slug_valid" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") <= 64),
  ADD CONSTRAINT "config_lines_name_valid" CHECK (char_length(btrim("name")) BETWEEN 1 AND 120),
  ADD CONSTRAINT "config_lines_content_version_positive" CHECK ("content_version" >= 1),
  -- A backstop only: the API caps the catalogue at 32 kB of compact JSON (jsonb text output is a little longer).
  ADD CONSTRAINT "config_lines_json_shape" CHECK (jsonb_typeof("options") = 'object' AND jsonb_typeof("carcass_defaults") = 'object'
    AND octet_length("options"::text) <= 131072 AND octet_length("carcass_defaults"::text) <= 8192);
ALTER TABLE "product_config_templates"
  ADD CONSTRAINT "product_config_templates_current_rev_positive" CHECK ("current_rev" >= 1);
ALTER TABLE "product_config_template_revs"
  ADD CONSTRAINT "product_config_template_revs_rev_positive" CHECK ("rev" >= 1),
  ADD CONSTRAINT "product_config_template_revs_payload_version_positive" CHECK ("payload_version" >= 1),
  -- The key columns are the identity; a payload never repeats them (no drift between payload and key).
  ADD CONSTRAINT "product_config_template_revs_payload_shape" CHECK (jsonb_typeof("payload") = 'object'
    AND NOT ("payload" ? 'productId') AND NOT ("payload" ? 'rev') AND octet_length("payload"::text) <= 131072);

-- Templates and revisions hang off OBJECT products only (the 20261027213000 parent rule).
CREATE TRIGGER "product_config_templates_object_parent_ins" BEFORE INSERT ON "product_config_templates" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('product_config_templates_object_parent');
CREATE TRIGGER "product_config_template_revs_object_parent_ins" BEFORE INSERT ON "product_config_template_revs" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('product_config_template_revs_object_parent');

-- A revision never changes. It is deleted only through its product's cascade (the surface-spec delete-guard shape), so
-- a product hard delete and the e2e clean-up keep working while a direct DELETE is refused.
CREATE FUNCTION "product_config_template_revs_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'A template revision is immutable' USING ERRCODE = '23514', CONSTRAINT = 'product_config_template_revs_immutable', TABLE = 'product_config_template_revs';
  END IF;
  IF EXISTS (SELECT 1 FROM products WHERE id = OLD.product_id) THEN
    RAISE EXCEPTION 'A template revision cannot be deleted while its product exists' USING ERRCODE = '23514', CONSTRAINT = 'product_config_template_revs_delete_guard', TABLE = 'product_config_template_revs';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "product_config_template_revs_guard_trg" BEFORE UPDATE OR DELETE ON "product_config_template_revs" FOR EACH ROW EXECUTE FUNCTION "product_config_template_revs_guard"();

-- A template keeps its product, line and module type; `current_rev` only moves forward (the native FK makes it name
-- an existing revision of the same product). It is deleted only through its product's cascade.
CREATE FUNCTION "product_config_templates_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM products WHERE id = OLD.product_id) THEN
      RAISE EXCEPTION 'A template cannot be deleted while its product exists' USING ERRCODE = '23514', CONSTRAINT = 'product_config_templates_delete_guard', TABLE = 'product_config_templates';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.product_id, NEW.line_id, NEW.module_type) IS DISTINCT FROM (OLD.product_id, OLD.line_id, OLD.module_type) THEN
    RAISE EXCEPTION 'A template cannot change its product, line or module type' USING ERRCODE = '23514', CONSTRAINT = 'product_config_templates_identity_immutable', TABLE = 'product_config_templates';
  END IF;
  IF NEW.current_rev < OLD.current_rev THEN
    RAISE EXCEPTION 'A template revision pointer only moves forward' USING ERRCODE = '23514', CONSTRAINT = 'product_config_templates_rev_forward', TABLE = 'product_config_templates';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "product_config_templates_guard_trg" BEFORE UPDATE OR DELETE ON "product_config_templates" FOR EACH ROW EXECUTE FUNCTION "product_config_templates_guard"();

-- What customers see changes when a template starts or moves to a new revision: one content-version bump per pointer
-- change (a revision insert alone is invisible until the pointer names it). The admin API then sets
-- moderated_version = content_version in the same transaction, so staff-authored content never enters the A10 queue.
CREATE FUNCTION "product_config_templates_content_touch"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.current_rev IS DISTINCT FROM OLD.current_rev THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "product_config_templates_content_touch_trg" AFTER INSERT OR UPDATE OF "current_rev" ON "product_config_templates" FOR EACH ROW EXECUTE FUNCTION "product_config_templates_content_touch"();

-- Consistency at commit (deferred, the CV2-03c / 05v-1 style). A template product is a price-0 OBJECT (not a bundle) of
-- its line owner in the `mutfak-modulu` leaf; that leaf holds template products only (exclusive both ways); every
-- revision belongs to a template. The product row is read FOR SHARE so a concurrent product update and template insert
-- cannot both pass their own commit-time check (write skew). A row gone at commit (cascade delete) is skipped.
CREATE FUNCTION "config_template_consistency"() RETURNS trigger AS $$
DECLARE
  pid text;
  r RECORD;
BEGIN
  IF TG_TABLE_NAME = 'products' THEN pid := NEW.id; ELSE pid := NEW.product_id; END IF;
  SELECT p.kind AS kind, p.is_bundle AS is_bundle, p.price AS price, p.vendor_id AS vendor_id, c.slug AS category_slug,
         t.product_id IS NOT NULL AS templated, l.owner_vendor_id AS owner_vendor_id
    INTO r
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN product_config_templates t ON t.product_id = p.id
    LEFT JOIN config_lines l ON l.id = t.line_id
   WHERE p.id = pid
     FOR SHARE OF p;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT r.templated THEN
    IF TG_TABLE_NAME = 'product_config_template_revs' THEN
      RAISE EXCEPTION 'A template revision requires its template' USING ERRCODE = '23514', CONSTRAINT = 'product_config_template_revs_template_required', TABLE = 'product_config_template_revs';
    END IF;
    IF r.category_slug = 'mutfak-modulu' THEN
      RAISE EXCEPTION 'The mutfak-modulu category holds configurable template products only' USING ERRCODE = '23514', CONSTRAINT = 'config_module_category_exclusive', TABLE = 'products';
    END IF;
    RETURN NULL;
  END IF;
  IF r.kind <> 'OBJECT' OR r.is_bundle OR r.price <> 0 THEN
    RAISE EXCEPTION 'A template product is a price-0 OBJECT product, not a bundle' USING ERRCODE = '23514', CONSTRAINT = 'config_template_product_shape', TABLE = 'product_config_templates';
  ELSIF r.vendor_id IS DISTINCT FROM r.owner_vendor_id THEN
    RAISE EXCEPTION 'A template product belongs to its line owner' USING ERRCODE = '23514', CONSTRAINT = 'config_template_vendor_match', TABLE = 'product_config_templates';
  ELSIF r.category_slug <> 'mutfak-modulu' THEN
    RAISE EXCEPTION 'A template product is filed under mutfak-modulu' USING ERRCODE = '23514', CONSTRAINT = 'config_template_category', TABLE = 'product_config_templates';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "product_config_templates_consistency_trg" AFTER INSERT OR UPDATE ON "product_config_templates" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "config_template_consistency"();
CREATE CONSTRAINT TRIGGER "product_config_template_revs_consistency_trg" AFTER INSERT ON "product_config_template_revs" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "config_template_consistency"();
CREATE CONSTRAINT TRIGGER "products_config_template_consistency_trg" AFTER INSERT OR UPDATE OF "price", "vendor_id", "category_id", "kind", "is_bundle" ON "products" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "config_template_consistency"();

-- A line keeps its owner (so a template's vendor never drifts from it).
CREATE FUNCTION "config_lines_owner_immutable"() RETURNS trigger AS $$
BEGIN
  IF (NEW.owner_vendor_id, NEW.owner_kind) IS DISTINCT FROM (OLD.owner_vendor_id, OLD.owner_kind) THEN
    RAISE EXCEPTION 'A configurable line cannot change its owner' USING ERRCODE = '23514', CONSTRAINT = 'config_lines_owner_immutable', TABLE = 'config_lines';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "config_lines_owner_immutable_trg" BEFORE UPDATE OF "owner_vendor_id", "owner_kind" ON "config_lines" FOR EACH ROW EXECUTE FUNCTION "config_lines_owner_immutable"();

-- The platform owner at commit (fail-closed, §3.3): ownerKind PLATFORM <=> the owner is a platform_vendors row, and a
-- platform vendor stays SUSPENDED, so every public APPROVED check keeps hiding it whatever writes the status.
CREATE FUNCTION "platform_owner_consistency"() RETURNS trigger AS $$
DECLARE
  vids text[];
  vid text;
  platform boolean;
BEGIN
  IF TG_TABLE_NAME = 'config_lines' THEN vids := ARRAY[NEW.owner_vendor_id];
  ELSIF TG_TABLE_NAME = 'vendor_profiles' THEN vids := ARRAY[NEW.id];
  ELSIF TG_OP = 'INSERT' THEN vids := ARRAY[NEW.vendor_id];
  ELSIF TG_OP = 'DELETE' THEN vids := ARRAY[OLD.vendor_id];
  ELSE vids := ARRAY[OLD.vendor_id, NEW.vendor_id]; END IF;
  FOREACH vid IN ARRAY vids LOOP
    platform := EXISTS (SELECT 1 FROM platform_vendors WHERE vendor_id = vid);
    IF EXISTS (SELECT 1 FROM config_lines WHERE owner_vendor_id = vid AND (owner_kind = 'PLATFORM') <> platform) THEN
      RAISE EXCEPTION 'A PLATFORM line is owned by a platform vendor and a VENDOR line by an ordinary vendor' USING ERRCODE = '23514', CONSTRAINT = 'config_line_owner_kind', TABLE = 'config_lines';
    END IF;
    IF platform AND EXISTS (SELECT 1 FROM vendor_profiles WHERE id = vid AND status <> 'SUSPENDED') THEN
      RAISE EXCEPTION 'A platform vendor stays SUSPENDED' USING ERRCODE = '23514', CONSTRAINT = 'platform_vendor_suspended', TABLE = 'platform_vendors';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "config_lines_platform_owner_trg" AFTER INSERT ON "config_lines" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "platform_owner_consistency"();
CREATE CONSTRAINT TRIGGER "platform_vendors_owner_trg" AFTER INSERT OR UPDATE OR DELETE ON "platform_vendors" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "platform_owner_consistency"();
CREATE CONSTRAINT TRIGGER "vendor_profiles_platform_status_trg" AFTER UPDATE OF "status" ON "vendor_profiles" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM NEW."status") EXECUTE FUNCTION "platform_owner_consistency"();
