-- Owner decision 2026-10-29 (docs/tasks/ai/AI-00-plan.md, decisions 7 and 8): the free end-user plan gets
-- 3 rooms, 3 designs, 100 items per design and LiDAR room capture. Plan bootstrap is create-only in
-- production, so the existing row is updated here. Subscriptions read quotas from the plan row, so no
-- subscription rows change. Only user_free is touched; paid plans and vendor plans keep their values.
UPDATE "plan_definitions"
SET "room_quota" = 3, "design_quota" = 3, "placement_quota" = 100, "capture_enabled" = TRUE
WHERE "code" = 'user_free' AND "audience" = 'END_USER';
