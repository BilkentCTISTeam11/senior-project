-- CV2-17 (spec docs/tasks/catalog/CV2-17-slug-tr-fold.md §5.1): the slug refold runs and the product slug redirects. Additive: two new
-- empty tables; no existing table, row, constraint or trigger is touched. `refold-slugs` (worker) is the only writer; the API resolver
-- (`products.service` detailBySlug, `credits.service` forProduct) reads `product_slug_redirects` after the live slug, and every slug
-- minter treats an `old_slug` as taken.
-- ON DELETE CASCADE on product_id: hard-deleting a product removes its redirect rows and so frees their old slugs (a soft delete,
-- `deleted_at`, keeps them). ON DELETE RESTRICT on run_id: a run is never deleted while it holds a redirect.
--
-- Prisma migrations are forward-only here. INVERSE (the lines marked --|; an operator runs them in one transaction) is allowed only
-- after every run is reverted (no run in status APPLIED or PARTIALLY_REVERTED): otherwise old product links stop resolving. The first
-- line refuses when such a run exists; the last one removes the history row so a later `prisma migrate deploy` re-applies it.
--| DO $$ BEGIN IF EXISTS (SELECT 1 FROM slug_refold_runs WHERE status <> 'REVERTED') THEN RAISE EXCEPTION 'CV2-17 inverse refused: a slug refold run is not reverted'; END IF; END $$;
--| DROP TABLE "product_slug_redirects";
--| DROP TABLE "slug_refold_runs";
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261104120000_product_slug_redirects';
SET LOCAL lock_timeout = '10s';   -- house pattern (20261102130000_catalog_surface_provenance)

CREATE TABLE "slug_refold_runs" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "plan_sha256" TEXT NOT NULL,
    "rows_sha256" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "tool_commit" TEXT NOT NULL,
    "counts" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reverted_at" TIMESTAMPTZ,

    CONSTRAINT "slug_refold_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "slug_refold_runs_scope_check" CHECK ("scope" IN ('importer', 'vendor', 'manual')),
    CONSTRAINT "slug_refold_runs_plan_sha256_check" CHECK ("plan_sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "slug_refold_runs_rows_sha256_check" CHECK ("rows_sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "slug_refold_runs_status_check" CHECK ("status" IN ('APPLIED', 'REVERTED', 'PARTIALLY_REVERTED')),
    CONSTRAINT "slug_refold_runs_reverted_check" CHECK (("status" = 'APPLIED') = ("reverted_at" IS NULL))
);

CREATE TABLE "product_slug_redirects" (
    "old_slug" TEXT NOT NULL,
    "new_slug" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_slug_redirects_pkey" PRIMARY KEY ("old_slug"),
    CONSTRAINT "product_slug_redirects_reason_check" CHECK ("reason" IN ('tr_fold_import', 'tr_fold_vendor', 'manual')),
    CONSTRAINT "product_slug_redirects_old_new_check" CHECK ("old_slug" <> "new_slug")
);

CREATE INDEX "product_slug_redirects_product_id_idx" ON "product_slug_redirects"("product_id");
CREATE INDEX "product_slug_redirects_run_id_idx" ON "product_slug_redirects"("run_id");

ALTER TABLE "product_slug_redirects" ADD CONSTRAINT "product_slug_redirects_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "product_slug_redirects" ADD CONSTRAINT "product_slug_redirects_run_id_fkey"
    FOREIGN KEY ("run_id") REFERENCES "slug_refold_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
