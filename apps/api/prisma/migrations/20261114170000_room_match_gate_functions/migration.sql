-- M9-4 audit 2026-11-15 S4: the matcher worker opens PHOTO (and SIZE) runs on its own (the delayed PHOTO fallback, the follow-up of a superseded run, the MATCHER_VERSION
-- re-run, the backfill of rooms that never got a run), and must ask the same question the API asks at Save: is the account an active customer with ROOM_DETECTOR, and for
-- photos does it hold the DETECTOR and OBJECT_PHOTOS consents right now (a withdrawal whose crop purge is still pending must stop the worker at once)?
-- The matcher's database role reads no `users` or `user_consents` row (and must not), so the answer is two SECURITY DEFINER functions that return one boolean for one id;
-- infra/matcher-db-role.sql grants EXECUTE on them to the role (a role is cluster-level and never created from a migration). No grant to PUBLIC.
-- A consent row counts when it is not withdrawn and carries a text version (a NULL version never counts for the detector consents). The REQUIRED text version and
-- DETECTOR_CONSENT_ENFORCED are API configuration and are not known here: where the API runs unenforced (rollout), the worker is stricter and runs no PHOTO pass for an account
-- without the rows; raising a required version needs a new migration that replaces matcher_photo_allowed (CREATE OR REPLACE) in the same release.
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION "matcher_room_allowed"(p_user_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."users" u
    WHERE u."id" = p_user_id AND u."deleted_at" IS NULL AND u."role" = 'END_USER'
      AND (u."status" <> 'SUSPENDED' OR (u."suspended_until" IS NOT NULL AND u."suspended_until" <= (now() AT TIME ZONE 'UTC')))
      AND 'ROOM_DETECTOR' = ANY (u."features"::text[])
  )
$$;

CREATE OR REPLACE FUNCTION "matcher_photo_allowed"(p_user_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT public."matcher_room_allowed"(p_user_id)
    AND EXISTS (SELECT 1 FROM public."user_consents" c WHERE c."user_id" = p_user_id AND c."type" = 'DETECTOR' AND c."withdrawn_at" IS NULL AND c."text_version" IS NOT NULL)
    AND EXISTS (SELECT 1 FROM public."user_consents" c WHERE c."user_id" = p_user_id AND c."type" = 'OBJECT_PHOTOS' AND c."withdrawn_at" IS NULL AND c."text_version" IS NOT NULL)
$$;

REVOKE ALL ON FUNCTION "matcher_room_allowed"(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "matcher_photo_allowed"(text) FROM PUBLIC;
