-- CV2-05v-1: product families (colour/size siblings as ordinary products grouped by a membership table).
-- DDL only. Two new tables, one enum, one function set. NO column is added to an existing table and NO existing row is
-- read-modified: the migration is fully reversible by dropping the objects created here (the exact reverse order is
-- asserted by apps/api/test/product-family.db-check.ts on a scratch database). Data (family and member rows) is only
-- ever written by the importer / API, never by this migration.

-- CreateEnum
CREATE TYPE "FamilyAxis" AS ENUM ('COLOUR', 'SIZE', 'COLOUR_SIZE', 'OTHER');

-- CreateTable
CREATE TABLE "product_families" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_families_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_family_members" (
    "product_id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "axis" "FamilyAxis" NOT NULL,
    "colour_hex" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_family_members_pkey" PRIMARY KEY ("product_id")
);

-- CreateIndex
CREATE INDEX "product_families_vendor_id_idx" ON "product_families"("vendor_id");

-- CreateIndex
CREATE INDEX "product_family_members_family_id_sort_order_idx" ON "product_family_members"("family_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "product_family_members_family_id_label_key" ON "product_family_members"("family_id", "label");

-- AddForeignKey
ALTER TABLE "product_families" ADD CONSTRAINT "product_families_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_family_members" ADD CONSTRAINT "product_family_members_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_family_members" ADD CONSTRAINT "product_family_members_family_id_fkey" FOREIGN KEY ("family_id") REFERENCES "product_families"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Value rules (stable names; the db-check asserts each one).
-- label_valid: 1..40 characters, no leading/trailing space, NFC-normalised, and no invisible or non-ASCII-space characters
-- (the application validator in apps/api/src/catalog/product-families.ts mirrors this exactly and the db-check proves the two
-- agree for every BMP code point). The ARE bracket lists U+0001-001F and 007F-009F (Cc), the Unicode Cf characters
-- (00AD, 0600-0605, 061C, 06DD, 070F, 0890-0891, 08E2, 180E, 200B-200F, 202A-202E, 2060-2064, 2066-206F, FEFF, FFF9-FFFB, E0001, E0020-E007F),
-- the line/paragraph separators 2028/2029 and every Zs except U+0020 (00A0, 1680, 2000-200A, 202F, 205F, 3000).
ALTER TABLE "product_family_members"
  ADD CONSTRAINT "product_family_members_label_valid"
    CHECK (
      char_length(btrim("label")) BETWEEN 1 AND 40
      AND "label" = btrim("label")
      AND "label" IS NFC NORMALIZED
      AND "label" !~ '[\u0001-\u001f\u007f-\u00a0\u00ad\u0600-\u0605\u061c\u06dd\u070f\u0890\u0891\u08e2\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\u2066-\u206f\u3000\ufeff\ufff9-\ufffb\U000e0001\U000e0020-\U000e007f]'
    ),
  ADD CONSTRAINT "product_family_members_colour_hex_valid"
    CHECK ("colour_hex" IS NULL OR "colour_hex" ~ '^#[0-9a-f]{6}$'),
  ADD CONSTRAINT "product_family_members_colour_axis"
    CHECK ("colour_hex" IS NULL OR "axis" IN ('COLOUR'::"FamilyAxis", 'COLOUR_SIZE'::"FamilyAxis"));

-- At most one default member per family. The importer always writes exactly one; reads fall back dynamically.
CREATE UNIQUE INDEX "product_family_members_one_default" ON "product_family_members"("family_id") WHERE "is_default";

-- A vendor never changes. Immediate BEFORE guards (also on standalone products): setting the same value is allowed,
-- any actual change is refused, so a family and its members can never drift to different vendors by an UPDATE.
CREATE FUNCTION "products_vendor_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    RAISE EXCEPTION 'Product vendor cannot be changed'
      USING ERRCODE = '23514', CONSTRAINT = 'products_vendor_immutable', TABLE = 'products';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "products_vendor_immutable_trg"
  BEFORE UPDATE OF "vendor_id" ON "products"
  FOR EACH ROW EXECUTE FUNCTION "products_vendor_immutable"();

CREATE FUNCTION "product_families_vendor_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    RAISE EXCEPTION 'Product family vendor cannot be changed'
      USING ERRCODE = '23514', CONSTRAINT = 'product_families_vendor_immutable', TABLE = 'product_families';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "product_families_vendor_immutable_trg"
  BEFORE UPDATE OF "vendor_id" ON "product_families"
  FOR EACH ROW EXECUTE FUNCTION "product_families_vendor_immutable"();

-- Membership consistency, checked on the final committed state (deferred, same style as CV2-03c): the member is an
-- OBJECT product, not a bundle, and belongs to the family's vendor. Fires on membership INSERT/UPDATE, on
-- products UPDATE OF vendor_id/is_bundle/kind and on product_families UPDATE OF vendor_id. A row that no longer
-- exists at commit (cascade delete) is skipped. The lookup takes FOR SHARE on the product row: a concurrent
-- `UPDATE products SET is_bundle = true` (FOR NO KEY UPDATE) and a membership insert (only FOR KEY SHARE through the
-- FK) would otherwise both pass their own commit-time check and commit a bundle as a member (write skew); with the lock
-- whichever commits second waits and re-reads the other's committed state. DB triggers stay authoritative under races and direct SQL; the
-- friendly 409 FAMILY_MEMBER_NOT_BUNDLE preflight belongs to 05v-2.
CREATE FUNCTION "product_family_members_object_only"() RETURNS trigger AS $$
DECLARE
  pids text[];
  pid text;
  member RECORD;
BEGIN
  IF TG_TABLE_NAME = 'product_family_members' THEN
    pids := ARRAY[NEW.product_id];
  ELSIF TG_TABLE_NAME = 'products' THEN
    pids := ARRAY[NEW.id];
  ELSE
    SELECT coalesce(array_agg(m.product_id), ARRAY[]::text[]) INTO pids
      FROM product_family_members m WHERE m.family_id = NEW.id;
  END IF;
  FOREACH pid IN ARRAY pids LOOP
    SELECT p.kind AS kind, p.is_bundle AS is_bundle, p.vendor_id AS product_vendor, f.vendor_id AS family_vendor
      INTO member
      FROM product_family_members m
      JOIN products p ON p.id = m.product_id
      JOIN product_families f ON f.id = m.family_id
     WHERE m.product_id = pid
       FOR SHARE OF p;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF member.kind <> 'OBJECT' THEN
      RAISE EXCEPTION 'A product family member must be an OBJECT product'
        USING ERRCODE = '23514', CONSTRAINT = 'product_family_members_object_only', TABLE = 'product_family_members';
    ELSIF member.is_bundle THEN
      RAISE EXCEPTION 'A product family member cannot be a bundle'
        USING ERRCODE = '23514', CONSTRAINT = 'product_family_members_not_bundle', TABLE = 'product_family_members';
    ELSIF member.product_vendor <> member.family_vendor THEN
      RAISE EXCEPTION 'A product family member must belong to the family vendor'
        USING ERRCODE = '23514', CONSTRAINT = 'product_family_members_vendor_match', TABLE = 'product_family_members';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "product_family_members_object_only_trg"
  AFTER INSERT OR UPDATE ON "product_family_members"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "product_family_members_object_only"();

CREATE CONSTRAINT TRIGGER "products_family_member_guard_trg"
  AFTER UPDATE OF "vendor_id", "is_bundle", "kind" ON "products"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD."vendor_id" IS DISTINCT FROM NEW."vendor_id" OR OLD."is_bundle" IS DISTINCT FROM NEW."is_bundle" OR OLD."kind" IS DISTINCT FROM NEW."kind")
  EXECUTE FUNCTION "product_family_members_object_only"();

CREATE CONSTRAINT TRIGGER "product_families_member_guard_trg"
  AFTER UPDATE OF "vendor_id" ON "product_families"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD."vendor_id" IS DISTINCT FROM NEW."vendor_id")
  EXECUTE FUNCTION "product_family_members_object_only"();
