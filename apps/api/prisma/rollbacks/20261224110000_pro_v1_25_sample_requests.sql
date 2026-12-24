-- Reviewed manual rollback of 20261224110000_pro_v1_25_sample_requests (PRO-V1-25). NOT a Prisma migration: it is never applied
-- automatically. Run it in ONE psql session, after a manual backup, on the target the owner named.
--
-- Turn SAMPLE_REQUESTS_ENABLED off first. The build before PRO-V1-25 runs on the migrated tables, but it does not delete delivery
-- addresses: when the API goes back to that build, run this file right after it, or at least
--   DELETE FROM sample_request_addresses;
--
-- It destroys the sample counter, the request history and the vendors' "offers samples" marks. The conversations and messages stay as
-- ordinary inquiries.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TABLE "sample_request_addresses";
DROP TABLE "sample_request_items";
DROP TABLE "sample_request_parts";
DROP TABLE "sample_requests";
DROP TABLE "vendor_sample_events";
DROP TYPE "SampleOutcome";
ALTER TABLE "products" DROP COLUMN "offers_samples";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261224110000_pro_v1_25_sample_requests';

COMMIT;
