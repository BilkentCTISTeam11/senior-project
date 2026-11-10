-- MUST run inside one transaction (psql -1 -f ...): the refusal guard and the drops are only atomic that way.
-- Reviewed rollback of 20261107200000_product_param_specs (CV2-16e0b). Refuses while any spec exists, so no stretch data is lost
-- silently; delete the rows deliberately first. Placed items carrying `params`/`host` in stored scenes are not touched (they would
-- need the API of the same release); roll the API back first, never below the first release that wrote such a scene.
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "product_param_specs") THEN
    RAISE EXCEPTION 'product_param_specs rollback refused: % row(s) exist', (SELECT count(*) FROM "product_param_specs");
  END IF;
END $$;
DROP TRIGGER "param_spec_content_touch_trg" ON "product_param_specs";
DROP TRIGGER "param_spec_revision_bump_trg" ON "product_param_specs";
DROP FUNCTION "param_spec_content_touch"();
DROP FUNCTION "param_spec_revision_bump"();
DROP TABLE "product_param_specs";
DROP TYPE "ParamHostKind";
DROP TYPE "ParamPriceUnit";
