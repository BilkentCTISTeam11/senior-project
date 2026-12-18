-- PRO-V1-2 smoke test fixes
-- B1: add token_hint to distinguish share rows without exposing the full token

ALTER TABLE project_shares ADD COLUMN token_hint VARCHAR(4) NOT NULL DEFAULT '';
