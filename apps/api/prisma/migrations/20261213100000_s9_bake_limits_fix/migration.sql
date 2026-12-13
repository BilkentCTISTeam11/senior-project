-- S9 audit fix: Correct bake limits for paid END_USER plans.
--
-- Context (should-fix S1): S6 renamed user_premium_* to user_plus_* and added Pro/Studio plans.
-- The subsequent S7-03 bake migration (20261208160000_design_bakes) updated the old user_premium_*
-- codes which no longer exist. This left all paid plans at the free-tier defaults (1024px, 2 bakes).
--
-- This migration sets the correct paid-tier values (2048px, 5 bakes) for all six paid END_USER plans.
-- Idempotent: safe to run multiple times; only updates rows that need it.
-- Additive: does not drop or rename anything.
--
-- INVERSE (if rolling back):
--| UPDATE "plan_definitions"
--|    SET "bake_max_resolution" = 1024, "bake_max_per_design" = 2
--|  WHERE "code" IN ('user_plus_monthly','user_plus_annual','user_pro_monthly','user_pro_annual','user_studio_monthly','user_studio_annual')
--|    AND "audience" = 'END_USER';
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261213100000_s9_bake_limits_fix';

SET LOCAL lock_timeout = '10s';

-- Update all paid END_USER plans to the correct bake limits
UPDATE "plan_definitions"
   SET "bake_max_resolution" = 2048,
       "bake_max_per_design" = 5
 WHERE "code" IN (
         'user_plus_monthly',
         'user_plus_annual',
         'user_pro_monthly',
         'user_pro_annual',
         'user_studio_monthly',
         'user_studio_annual'
       )
   AND "audience" = 'END_USER'
   AND ("bake_max_resolution" <> 2048 OR "bake_max_per_design" <> 5);
