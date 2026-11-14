-- M9-4 P1b licence decision (owner, 2026-11-14): every catalogue vector records the catalogue SOURCE of its image (abo, renoda-fixture, renoda-blender,
-- renoda-sam3d, renoda-paint, ambientcg, polyhaven, or 'vendor' for a product with no catalog_source_products row), so the vectors of one source can be
-- deleted if the decision for it changes: DELETE FROM product_image_vectors WHERE source = '<key>'. The model version is already part of the key
-- (model, revision). Additive; the table is empty everywhere it exists today. 'unknown' is never in the matcher's allowlist, so it is never read.
ALTER TABLE "product_image_vectors" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE "product_image_vectors" ADD CONSTRAINT "product_image_vectors_source_check" CHECK (length("source") BETWEEN 1 AND 40);
CREATE INDEX "product_image_vectors_source_idx" ON "product_image_vectors" ("source", "model", "revision");
