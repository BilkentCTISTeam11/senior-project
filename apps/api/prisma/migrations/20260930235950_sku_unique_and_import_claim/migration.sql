-- A stock code is unique per vendor among live products (compared case-insensitively, as the application does).
-- The application check stays for the friendly error; this index is what makes concurrent writes safe.
CREATE UNIQUE INDEX "products_vendor_id_sku_live_key" ON "products" ("vendor_id", lower("sku")) WHERE "sku" IS NOT NULL AND "deleted_at" IS NULL;

-- A CSV import is claimed before it is applied, so two commits of the same import cannot both run.
ALTER TYPE "ImportStatus" ADD VALUE 'IMPORTING';
