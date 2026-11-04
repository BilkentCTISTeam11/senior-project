-- CV3-02c §11 / architect review F7: the seed key of a template that the line seed CLI (`config-line:seed`) created, so
-- a re-run finds it by `(line_id, seed_key)` instead of the vendor-facing `products.sku`. Forward-only and additive: one
-- nullable column (no default, so no row is rewritten), one CHECK on its shape and one unique index. Templates authored
-- in the admin API keep NULL; any number of NULLs may share a line. The unique index also makes a concurrent double
-- seed run fail instead of creating the same template twice (the CLI additionally serialises on an advisory lock).
-- Reviewed rollback: prisma/rollbacks/20261030150000_cv3_template_seed_key.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "product_config_templates" ADD COLUMN "seed_key" TEXT;

ALTER TABLE "product_config_templates" ADD CONSTRAINT "product_config_templates_seed_key_valid"
  CHECK ("seed_key" IS NULL OR "seed_key" ~ '^[a-z0-9][a-z0-9-]{0,63}$');

CREATE UNIQUE INDEX "product_config_templates_line_id_seed_key_key" ON "product_config_templates"("line_id", "seed_key");
