-- TF-11 (App Review 1.2): the customer can block the store in a conversation ("Engelle"); while set, neither side can write.
--
-- Back-compatible: nullable, no default; code from before this migration never names it, so the migration is applied
-- BEFORE the code that reads and writes it.
ALTER TABLE "inquiry_threads" ADD COLUMN "blocked_by_user_at" TIMESTAMP(3);
