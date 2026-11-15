-- M9-4 audit 2026-11-15 S4: the matcher worker opens PHOTO (and SIZE) runs on its own (the delayed PHOTO fallback, the follow-up of a superseded run, the MATCHER_VERSION
-- re-run, the backfill of rooms that never got a run), and must ask the same question the API asks at Save: is the account an active customer with ROOM_DETECTOR, and for
-- photos does it hold the DETECTOR and OBJECT_PHOTOS consents right now (a withdrawal whose crop purge is still pending must stop the worker at once)?
-- The matcher's database role reads no `users` or `user_consents` row (and must not), so the answer is two SECURITY DEFINER functions that return one boolean for one id;
-- infra/matcher-db-role.sql grants EXECUTE on them to the role (a role is cluster-level and never created from a migration). No grant to PUBLIC.
-- Not checked here, on purpose: the consent TEXT version and DETECTOR_CONSENT_ENFORCED (API configuration). The worker therefore enforces the live consent rows whatever the
-- API's rollout switch says: stricter than the API where enforcement is off, equal where it is on, and a stale text version is the API's re-consent screen's to resolve.
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION "matcher_room_allowed"(p_user_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."users" u
    WHERE u."id" = p_user_id AND u."deleted_at" IS NULL AND u."role" = 'END_USER'
      AND (u."status" <> 'SUSPENDED' OR (u."suspended_until" IS NOT NULL AND u."suspended_until" <= now()))
      AND 'ROOM_DETECTOR' = ANY (u."features"::text[])
  )
$$;

CREATE OR REPLACE FUNCTION "matcher_photo_allowed"(p_user_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT public."matcher_room_allowed"(p_user_id)
    AND EXISTS (SELECT 1 FROM public."user_consents" c WHERE c."user_id" = p_user_id AND c."type" = 'DETECTOR' AND c."withdrawn_at" IS NULL)
    AND EXISTS (SELECT 1 FROM public."user_consents" c WHERE c."user_id" = p_user_id AND c."type" = 'OBJECT_PHOTOS' AND c."withdrawn_at" IS NULL)
$$;

REVOKE ALL ON FUNCTION "matcher_room_allowed"(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "matcher_photo_allowed"(text) FROM PUBLIC;
