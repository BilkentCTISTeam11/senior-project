-- P7 (founder decision D3, 2026-11-30): vendor sign-up is an application only. No plan is promised before the
-- company is incorporated, so a self-registered vendor gets a non-public plan with zero listings and waits for
-- approval. `vendor_free` stays for the imported and platform vendors only, and leaves the public plan lists.
-- Additive: one column with a default, one new plan row, two flag moves. No vendor row changes plan.

-- AlterTable
ALTER TABLE "plan_definitions" ADD COLUMN "is_public" BOOLEAN NOT NULL DEFAULT true;

UPDATE "plan_definitions" SET "is_public" = false WHERE "code" = 'vendor_free';

-- On a database the bootstrap has already filled (it is create-only in production, so it would add the new plan
-- next to vendor_free as a second default and refuse). A fresh database gets the plan from the bootstrap instead.
-- The values equal `planDefinitions()` in apps/api/src/bootstrap/plans.ts.
INSERT INTO "plan_definitions" (
  "id", "audience", "code", "name", "period", "price", "currency",
  "listing_quota", "model_quota", "ai_enabled", "ai_allowance", "visual_search_quota",
  "is_default", "is_public", "sort_order"
)
SELECT gen_random_uuid()::text, 'VENDOR', 'vendor_application', 'Başvuru', 'NONE', 0, 'TRY',
       0, 0, false, 0, 0,
       true, false, -1
 WHERE EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'vendor_free')
ON CONFLICT ("code") DO NOTHING;

-- Registration reads the one default VENDOR plan: move the flag only when the application plan holds it.
UPDATE "plan_definitions" SET "is_default" = false
 WHERE "audience" = 'VENDOR' AND "code" <> 'vendor_application' AND "is_default"
   AND EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'vendor_application' AND "is_default");
