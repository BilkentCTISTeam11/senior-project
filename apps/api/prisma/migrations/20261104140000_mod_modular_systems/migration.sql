-- MOD-1b: modular systems (vendor-owned modular sofa series), their immutable revisions and the module × finish ->
-- product mapping. Forward-only. Three new tables and two enums; NO existing column or row is changed. The only change to
-- existing tables is a set of deferred consistency triggers on products, product_variants and categories that fire only
-- for mapped rows (an early EXISTS exit keeps every other product update cheap). Data is written only by the admin API
-- (apps/api/src/modular-systems), never by this migration.
-- Reviewed rollback: prisma/rollbacks/20261104140000_mod_modular_systems.sql (hides every system first, refuses to
-- orphan designs that hold compositions).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- CreateEnum
CREATE TYPE "ModularSystemKind" AS ENUM ('SOFA', 'WARDROBE');

-- CreateEnum
CREATE TYPE "ModularSystemStatus" AS ENUM ('DRAFT', 'ACTIVE', 'HIDDEN');

-- CreateTable
CREATE TABLE "modular_systems" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ModularSystemKind" NOT NULL DEFAULT 'SOFA',
    "category_id" TEXT NOT NULL,
    "status" "ModularSystemStatus" NOT NULL DEFAULT 'DRAFT',
    "current_rev" INTEGER,
    "published_rev" INTEGER,
    "content_version" INTEGER NOT NULL DEFAULT 1,
    "moderated_version" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "modular_systems_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "modular_system_revs" (
    "system_id" TEXT NOT NULL,
    "rev" INTEGER NOT NULL,
    "payload_version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "modular_system_revs_pkey" PRIMARY KEY ("system_id","rev")
);

-- CreateTable
CREATE TABLE "modular_system_products" (
    "id" TEXT NOT NULL,
    "system_id" TEXT NOT NULL,
    "module_key" TEXT NOT NULL,
    "finish_key" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "modular_system_products_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "modular_systems_slug_key" ON "modular_systems"("slug");

-- CreateIndex
CREATE INDEX "modular_systems_vendor_id_idx" ON "modular_systems"("vendor_id");

-- CreateIndex
CREATE INDEX "modular_systems_category_id_idx" ON "modular_systems"("category_id");

-- CreateIndex
CREATE INDEX "modular_system_products_product_id_idx" ON "modular_system_products"("product_id");

-- CreateIndex
CREATE INDEX "modular_system_products_variant_id_idx" ON "modular_system_products"("variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "modular_system_products_system_id_module_key_finish_key_key" ON "modular_system_products"("system_id", "module_key", "finish_key");

-- AddForeignKey
ALTER TABLE "modular_systems" ADD CONSTRAINT "modular_systems_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "modular_systems" ADD CONSTRAINT "modular_systems_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "modular_systems" ADD CONSTRAINT "modular_systems_id_current_rev_fkey" FOREIGN KEY ("id", "current_rev") REFERENCES "modular_system_revs"("system_id", "rev") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "modular_system_revs" ADD CONSTRAINT "modular_system_revs_system_id_fkey" FOREIGN KEY ("system_id") REFERENCES "modular_systems"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "modular_system_products" ADD CONSTRAINT "modular_system_products_system_id_fkey" FOREIGN KEY ("system_id") REFERENCES "modular_systems"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "modular_system_products" ADD CONSTRAINT "modular_system_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "modular_system_products" ADD CONSTRAINT "modular_system_products_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Value rules (stable names; test/run-migration-chain.cjs S3 exercises each guard).
ALTER TABLE "modular_systems"
  -- The reserved words keep a slug from shadowing the public routes /modular-systems/revisions and /by-product/:id.
  ADD CONSTRAINT "modular_systems_slug_valid" CHECK ("slug" ~ '^[a-z0-9-]{2,80}$' AND "slug" NOT IN ('revisions', 'by-product')),
  ADD CONSTRAINT "modular_systems_name_valid" CHECK (char_length("name") BETWEEN 1 AND 120 AND "name" = btrim("name")),
  -- WARDROBE is reserved for CV3-09; v1 systems are sofas.
  ADD CONSTRAINT "modular_systems_kind_v1" CHECK ("kind" = 'SOFA'),
  ADD CONSTRAINT "modular_systems_content_version_positive" CHECK ("content_version" >= 1),
  -- ACTIVE and HIDDEN systems always have a current revision (a saved design may pin it).
  ADD CONSTRAINT "modular_systems_rev_state" CHECK ("status" = 'DRAFT' OR "current_rev" IS NOT NULL),
  -- The published revision never passes the current one, and an ACTIVE system has published its current revision (a
  -- revision appended while DRAFT or HIDDEN stays unpublished until the system is ACTIVE again).
  ADD CONSTRAINT "modular_systems_published_rev_valid" CHECK ("published_rev" IS NULL OR ("current_rev" IS NOT NULL AND "published_rev" BETWEEN 1 AND "current_rev")),
  ADD CONSTRAINT "modular_systems_published_rev_state" CHECK ("status" <> 'ACTIVE' OR "published_rev" = "current_rev");
ALTER TABLE "modular_system_revs"
  ADD CONSTRAINT "modular_system_revs_rev_positive" CHECK ("rev" >= 1),
  ADD CONSTRAINT "modular_system_revs_payload_version_positive" CHECK ("payload_version" >= 1),
  -- A backstop for the API's 32 kB limit (zod + validateModularRevPayload); jsonb text output is a little longer.
  ADD CONSTRAINT "modular_system_revs_payload_shape" CHECK (jsonb_typeof("payload") = 'object' AND octet_length("payload"::text) <= 40000);
ALTER TABLE "modular_system_products"
  ADD CONSTRAINT "modular_system_products_keys_valid" CHECK ("module_key" ~ '^[a-z0-9_-]{1,40}$' AND "finish_key" ~ '^[a-z0-9_-]{1,40}$');

-- Every (product, variant) target maps to exactly one (system, moduleKey, finishKey): one NULL-variant row per product,
-- one row per (product, variant); the triggers below add "one system per product" and "no NULL/variant mix".
CREATE UNIQUE INDEX "modular_system_products_product_uniq" ON "modular_system_products" ("product_id") WHERE "variant_id" IS NULL;
CREATE UNIQUE INDEX "modular_system_products_variant_uniq" ON "modular_system_products" ("product_id", "variant_id") WHERE "variant_id" IS NOT NULL;

-- A revision never changes. It is deleted only through its system's cascade (a system is deleted only while DRAFT).
-- Same pattern as CV3-01b's product_config_template_revs_guard (that function is hard-wired to products).
CREATE FUNCTION "modular_system_revs_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'modular_system_revs_immutable: A modular system revision is immutable' USING ERRCODE = '23514', CONSTRAINT = 'modular_system_revs_immutable', TABLE = 'modular_system_revs';
  END IF;
  IF EXISTS (SELECT 1 FROM modular_systems WHERE id = OLD.system_id) THEN
    RAISE EXCEPTION 'modular_system_revs_delete_guard: A modular system revision cannot be deleted while its system exists' USING ERRCODE = '23514', CONSTRAINT = 'modular_system_revs_delete_guard', TABLE = 'modular_system_revs';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;
CREATE TRIGGER "modular_system_revs_guard_trg" BEFORE UPDATE OR DELETE ON "modular_system_revs" FOR EACH ROW EXECUTE FUNCTION "modular_system_revs_guard"();

-- A system keeps its id, vendor, kind and category; `current_rev` only moves forward (the native FK makes it name an
-- existing revision of the same system) and never returns to NULL, and so does `published_rev`; the status moves DRAFT -> ACTIVE and ACTIVE <-> HIDDEN
-- only, so every revision a saved design may pin stays readable; a system is deleted only while DRAFT.
CREATE FUNCTION "modular_systems_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'modular_systems_delete_guard: A published modular system cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'modular_systems_delete_guard', TABLE = 'modular_systems';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.id, NEW.vendor_id, NEW.kind, NEW.category_id) IS DISTINCT FROM (OLD.id, OLD.vendor_id, OLD.kind, OLD.category_id) THEN
    RAISE EXCEPTION 'modular_systems_identity_immutable: A modular system cannot change its vendor, kind or category' USING ERRCODE = '23514', CONSTRAINT = 'modular_systems_identity_immutable', TABLE = 'modular_systems';
  END IF;
  IF OLD.current_rev IS NOT NULL AND (NEW.current_rev IS NULL OR NEW.current_rev < OLD.current_rev) THEN
    RAISE EXCEPTION 'modular_systems_rev_forward: A modular system revision pointer only moves forward' USING ERRCODE = '23514', CONSTRAINT = 'modular_systems_rev_forward', TABLE = 'modular_systems';
  END IF;
  IF OLD.published_rev IS NOT NULL AND (NEW.published_rev IS NULL OR NEW.published_rev < OLD.published_rev) THEN
    RAISE EXCEPTION 'modular_systems_published_forward: The published revision only moves forward' USING ERRCODE = '23514', CONSTRAINT = 'modular_systems_published_forward', TABLE = 'modular_systems';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT ((OLD.status = 'DRAFT' AND NEW.status = 'ACTIVE') OR (OLD.status IN ('ACTIVE', 'HIDDEN') AND NEW.status IN ('ACTIVE', 'HIDDEN'))) THEN
    RAISE EXCEPTION 'modular_systems_status_path: A modular system moves DRAFT -> ACTIVE and ACTIVE <-> HIDDEN only' USING ERRCODE = '23514', CONSTRAINT = 'modular_systems_status_path', TABLE = 'modular_systems';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;
CREATE TRIGGER "modular_systems_guard_trg" BEFORE UPDATE OR DELETE ON "modular_systems" FOR EACH ROW EXECUTE FUNCTION "modular_systems_guard"();

-- One mapping row against its product, variant and system (a row gone at commit is skipped). `fresh` = a new or changed
-- mapping row, which may not point to a soft-deleted product; soft-deleting, deactivating or taking down an already
-- mapped product is not refused (designs handle it with COMPOSITION_MEMBER_MISSING, public reads filter it out).
CREATE FUNCTION "modular_mapping_check"(mid text, fresh boolean) RETURNS void AS $$
DECLARE
  k RECORD;
  r RECORD;
BEGIN
  SELECT m.variant_id, p.category_id INTO k
    FROM modular_system_products m JOIN products p ON p.id = m.product_id
   WHERE m.id = mid;
  IF NOT FOUND THEN RETURN; END IF;
  -- Hold the product's category chain (three levels) and the variant row FOR SHARE, so a concurrent reparent or variant
  -- move (an UPDATE of those rows) waits for this transaction, or this check waits for it and then sees its result.
  PERFORM 1 FROM categories c
   WHERE c.id IN (
     WITH RECURSIVE up(id, parent_id, depth) AS (
       SELECT c0.id, c0.parent_id, 0 FROM categories c0 WHERE c0.id = k.category_id
       UNION ALL
       SELECT c1.id, c1.parent_id, up.depth + 1 FROM categories c1 JOIN up ON c1.id = up.parent_id WHERE up.depth < 2
     )
     SELECT up.id FROM up)
   ORDER BY c.id
     FOR SHARE OF c;
  IF k.variant_id IS NOT NULL THEN
    PERFORM 1 FROM product_variants v WHERE v.id = k.variant_id FOR SHARE;
  END IF;
  SELECT m.id, m.system_id, m.product_id, m.variant_id, s.vendor_id AS system_vendor, s.category_id AS system_category,
         p.kind::text AS kind, p.is_bundle, p.vendor_id AS product_vendor, p.category_id AS product_category, p.deleted_at
    INTO r
    FROM modular_system_products m
    JOIN modular_systems s ON s.id = m.system_id
    JOIN products p ON p.id = m.product_id
   WHERE m.id = mid;
  IF NOT FOUND THEN RETURN; END IF;
  IF r.kind <> 'OBJECT' OR r.is_bundle THEN
    RAISE EXCEPTION 'modular_mapping_product_shape: A modular module product is an OBJECT product, not a bundle' USING ERRCODE = '23514', CONSTRAINT = 'modular_mapping_product_shape', TABLE = 'modular_system_products';
  END IF;
  IF r.product_vendor IS DISTINCT FROM r.system_vendor THEN
    RAISE EXCEPTION 'modular_mapping_vendor_match: A modular module product belongs to the system vendor' USING ERRCODE = '23514', CONSTRAINT = 'modular_mapping_vendor_match', TABLE = 'modular_system_products';
  END IF;
  -- The system category or one of its descendants: a bounded walk up from the product's category (three levels).
  IF NOT EXISTS (
    WITH RECURSIVE up(id, parent_id, depth) AS (
      SELECT c.id, c.parent_id, 0 FROM categories c WHERE c.id = r.product_category
      UNION ALL
      SELECT c.id, c.parent_id, up.depth + 1 FROM categories c JOIN up ON c.id = up.parent_id WHERE up.depth < 2
    )
    SELECT 1 FROM up WHERE up.id = r.system_category
  ) THEN
    RAISE EXCEPTION 'modular_mapping_category_subtree: A modular module product is filed under the system category' USING ERRCODE = '23514', CONSTRAINT = 'modular_mapping_category_subtree', TABLE = 'modular_system_products';
  END IF;
  IF r.variant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.id = r.variant_id AND v.product_id = r.product_id) THEN
    RAISE EXCEPTION 'modular_mapping_variant_owner: A mapped variant belongs to the mapped product' USING ERRCODE = '23514', CONSTRAINT = 'modular_mapping_variant_owner', TABLE = 'modular_system_products';
  END IF;
  IF EXISTS (SELECT 1 FROM modular_system_products o WHERE o.product_id = r.product_id AND o.system_id <> r.system_id) THEN
    RAISE EXCEPTION 'modular_mapping_one_system: A product belongs to one modular system' USING ERRCODE = '23514', CONSTRAINT = 'modular_mapping_one_system', TABLE = 'modular_system_products';
  END IF;
  IF EXISTS (
    SELECT 1 FROM modular_system_products o
     WHERE o.product_id = r.product_id AND o.system_id = r.system_id AND o.id <> r.id AND ((o.variant_id IS NULL) <> (r.variant_id IS NULL))
  ) THEN
    RAISE EXCEPTION 'modular_mapping_variant_mix: A product is mapped either without a variant or by variants only' USING ERRCODE = '23514', CONSTRAINT = 'modular_mapping_variant_mix', TABLE = 'modular_system_products';
  END IF;
  IF fresh AND r.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'modular_mapping_product_live: A deleted product cannot be mapped' USING ERRCODE = '23514', CONSTRAINT = 'modular_mapping_product_live', TABLE = 'modular_system_products';
  END IF;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;

-- Consistency at commit (deferred). On a mapping write the product row is locked FOR NO KEY UPDATE first (FOR SHARE is
-- not enough: two shared locks do not conflict), and the checks then run as fresh statements, so two concurrent writers of
-- one product serialise and the second sees the first's committed row (READ COMMITTED). Product, variant and category
-- changes re-check only the mapping rows they can affect; an unmapped row leaves at the first EXISTS.
CREATE FUNCTION "modular_system_mapping_consistency"() RETURNS trigger AS $$
DECLARE
  mid text;
BEGIN
  IF TG_TABLE_NAME = 'modular_system_products' THEN
    PERFORM 1 FROM products WHERE id = NEW.product_id FOR NO KEY UPDATE;
    PERFORM modular_mapping_check(NEW.id, TG_OP = 'INSERT' OR (OLD.product_id, OLD.variant_id) IS DISTINCT FROM (NEW.product_id, NEW.variant_id));
  ELSIF TG_TABLE_NAME = 'products' THEN
    IF NOT EXISTS (SELECT 1 FROM modular_system_products WHERE product_id = NEW.id) THEN RETURN NULL; END IF;
    FOR mid IN SELECT id FROM modular_system_products WHERE product_id = NEW.id ORDER BY id LOOP
      PERFORM modular_mapping_check(mid, false);
    END LOOP;
  ELSIF TG_TABLE_NAME = 'product_variants' THEN
    IF NOT EXISTS (SELECT 1 FROM modular_system_products WHERE variant_id = NEW.id) THEN RETURN NULL; END IF;
    FOR mid IN SELECT id FROM modular_system_products WHERE variant_id = NEW.id ORDER BY id LOOP
      PERFORM modular_mapping_check(mid, false);
    END LOOP;
  ELSIF TG_TABLE_NAME = 'categories' THEN
    -- The moved node and its descendants (categories are at most three levels deep).
    FOR mid IN
      SELECT m.id FROM modular_system_products m JOIN products p ON p.id = m.product_id
       WHERE p.category_id IN (
         SELECT c.id FROM categories c WHERE c.id = NEW.id OR c.parent_id = NEW.id
            OR c.parent_id IN (SELECT c2.id FROM categories c2 WHERE c2.parent_id = NEW.id))
       ORDER BY m.id
    LOOP
      PERFORM modular_mapping_check(mid, false);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;
CREATE CONSTRAINT TRIGGER "modular_system_products_consistency_trg" AFTER INSERT OR UPDATE ON "modular_system_products"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "modular_system_mapping_consistency"();
CREATE CONSTRAINT TRIGGER "products_modular_mapping_consistency_trg" AFTER UPDATE OF "vendor_id", "category_id", "kind", "is_bundle" ON "products"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD."vendor_id", OLD."category_id", OLD."kind", OLD."is_bundle") IS DISTINCT FROM (NEW."vendor_id", NEW."category_id", NEW."kind", NEW."is_bundle"))
  EXECUTE FUNCTION "modular_system_mapping_consistency"();
CREATE CONSTRAINT TRIGGER "product_variants_modular_mapping_consistency_trg" AFTER UPDATE OF "product_id" ON "product_variants"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."product_id" IS DISTINCT FROM NEW."product_id")
  EXECUTE FUNCTION "modular_system_mapping_consistency"();
CREATE CONSTRAINT TRIGGER "categories_modular_mapping_consistency_trg" AFTER UPDATE OF "parent_id" ON "categories"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."parent_id" IS DISTINCT FROM NEW."parent_id")
  EXECUTE FUNCTION "modular_system_mapping_consistency"();
