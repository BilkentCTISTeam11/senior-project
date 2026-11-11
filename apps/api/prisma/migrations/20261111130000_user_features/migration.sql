-- M9-1a: per-account feature flags (owner decision 2026-10-30: the detector is enabled per account, team accounts first).
-- Additive: a new enum and a NOT NULL array column defaulting to empty, so every existing account has no feature.
CREATE TYPE "UserFeature" AS ENUM ('ROOM_DETECTOR');

ALTER TABLE "users" ADD COLUMN "features" "UserFeature"[] NOT NULL DEFAULT ARRAY[]::"UserFeature"[];
