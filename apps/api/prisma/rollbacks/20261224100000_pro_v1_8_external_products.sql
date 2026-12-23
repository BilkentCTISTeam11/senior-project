-- Reviewed manual rollback of 20261224100000_pro_v1_8_external_products (PRO-V1-8). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner
-- named, and only AFTER the API code that reads external products has been rolled back. Drops the new table and enum only; no
-- existing table is touched. Destroys every off-platform product of every project. Their photos (product-photos/ inside each
-- project's folder under presentations/ in the asset bucket) are not removed by this script; they still go when the project or the
-- account is deleted. Do not run it once designs hold `external:` items (part 2): turn EXTERNAL_PRODUCTS_ENABLED off instead.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "external_products";
DROP TYPE IF EXISTS "ExternalProductKind";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261224100000_pro_v1_8_external_products';
COMMIT;
