-- Rollback: PRO-V1-2 smoke test fixes
-- B1: remove token_hint column

ALTER TABLE project_shares DROP COLUMN token_hint;
