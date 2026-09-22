-- The add_favorites migration (20260920123106) dropped these two indexes:
-- Prisma diffed against schema.prisma, which can't express GIN/GiST indexes
-- on Unsupported columns without the `extendedIndexes` preview feature, so it
-- doesn't know they exist and regenerates a DROP INDEX for them on every
-- `prisma migrate dev`. See apps/api/prisma/README.md for how to avoid this
-- happening again.

-- CreateIndex
CREATE INDEX "products_search_vector_idx" ON "products" USING GIN ("searchVector");

-- CreateIndex
CREATE INDEX "store_locations_geom_idx" ON "store_locations" USING GIST ("geom");
