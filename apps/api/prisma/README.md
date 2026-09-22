# Prisma migrations

## Hand-written indexes on `Unsupported` columns

`products.searchVector` (tsvector) and `store_locations.geom` (geography) are
declared in `schema.prisma` as `Unsupported(...)`, because expressing GIN/GiST
index types would require the `extendedIndexes` preview feature, which this
project doesn't enable. Their indexes (`products_search_vector_idx`,
`store_locations_geom_idx`) were created by hand in the
`20260910150000_search_and_geo` migration and are invisible to Prisma's schema
diff.

**Consequence:** running `prisma migrate dev` after this point will diff the
live database against `schema.prisma`, not find these indexes there, and
generate a migration that drops them (this happened once already, in
`20260920123106_add_favorites` — recovered in
`20260922090000_restore_search_and_geo_indexes`).

**When you run `prisma migrate dev` and it proposes `DROP INDEX
"products_search_vector_idx"` and/or `DROP INDEX
"store_locations_geom_idx"`:** delete those two lines from the generated
migration.sql before committing it. Never edit an already-applied migration
file to remove them — add a new migration instead.
