-- Reviewed manual rollback of 20261214150000_pro_v1_6_quote_requests (PRO-V1-6). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner
-- named, and only AFTER the API code that reads quote requests has been rolled back. The inquiry threads and their messages
-- stay (they are ordinary inquiries); only their link to the quote request and the professional label are dropped. Destroys
-- every quote request row and the whole vendor request meter.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "vendor_request_events";
ALTER TABLE "inquiry_threads" DROP CONSTRAINT IF EXISTS "inquiry_threads_quote_request_id_fkey";
DROP INDEX IF EXISTS "inquiry_threads_quote_request_id_idx";
ALTER TABLE "inquiry_threads" DROP COLUMN IF EXISTS "quote_request_id", DROP COLUMN IF EXISTS "professional";
DROP TABLE IF EXISTS "project_quote_requests";
DROP TYPE IF EXISTS "VendorRequestSource";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261214150000_pro_v1_6_quote_requests';
COMMIT;
