-- CV2-05v-1b: material as a variant axis next to colour and size (owner Q1, 2026-10-29).
-- Forward-only. Adds the four material combinations to "FamilyAxis" and widens the swatch-colour CHECK to the axes that carry
-- a colour. It rewrites no row. PostgreSQL forbids USING an enum value that was added in the same transaction, so the new
-- CHECK compares the axis as text (the four literals never need to be cast to the enum here). An enum value cannot be dropped:
-- the operator reset in test/run-product-family.cjs restores the 05v-1 CHECK (only while no row uses a new value) and leaves
-- the harmless extra values in place; 20261029110000_product_families is not edited.
SET LOCAL lock_timeout = '10s';

ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'MATERIAL';
ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'COLOUR_MATERIAL';
ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'MATERIAL_SIZE';
ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'COLOUR_MATERIAL_SIZE';

ALTER TABLE "product_family_members" DROP CONSTRAINT "product_family_members_colour_axis";
ALTER TABLE "product_family_members" ADD CONSTRAINT "product_family_members_colour_axis"
  CHECK ("colour_hex" IS NULL OR "axis"::text IN ('COLOUR', 'COLOUR_SIZE', 'COLOUR_MATERIAL', 'COLOUR_MATERIAL_SIZE'));
