-- OC-08c capture pre-checks (docs/tasks/capture/OC-08-capture-ai.md, part 2 "Pre-check"). Additive: one table, no enum.
-- A row is one answered pre-check of a product: what the model read from one or two photos before or at the start of a shoot
-- (route, complexity, reflectivity, scan blockers, whether the first photo is frontal and the front face's ratio, the
-- conditions it saw, the photo slot of each photo). The photos are not kept. The route proposal, the size verdict and the
-- advice shown are derived at read. Codes are text checked against the lists of today; the API drops what it does not know.
-- No personal data. Deleted with its product.
-- Reviewed rollback: prisma/rollbacks/20261114180000_capture_prechecks.sql.
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "capture_prechecks" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "requested_by_id" TEXT,
    "source" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "complexity" TEXT,
    "reflective" TEXT,
    "blockers" JSONB NOT NULL,
    "frontal" BOOLEAN,
    "front_ratio" DOUBLE PRECISION,
    "conditions" JSONB NOT NULL,
    "photo_slots" JSONB NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "ai_call_id" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capture_prechecks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "capture_prechecks_source_check" CHECK ("source" IN ('PHOTOS', 'SCAN_FRAMES')),
    CONSTRAINT "capture_prechecks_route_check" CHECK ("route" IN ('SCAN', 'PHOTO', 'EITHER')),
    -- The ratio the parser keeps: width over height of a front face, between 1:20 and 20:1.
    CONSTRAINT "capture_prechecks_front_ratio_check" CHECK ("front_ratio" IS NULL OR ("front_ratio" >= 0.05 AND "front_ratio" <= 20)),
    CONSTRAINT "capture_prechecks_lists_check" CHECK (
        jsonb_typeof("blockers") = 'array' AND jsonb_typeof("conditions") = 'array' AND jsonb_typeof("photo_slots") = 'array'),
    -- The ledger's operation id of the call (the AiClient pattern ^[a-zA-Z0-9_-]{1,128}$).
    CONSTRAINT "capture_prechecks_operation_id_check" CHECK ("operation_id" ~ '^precheck-[0-9a-f-]{36}$')
);

-- CreateIndex
CREATE INDEX "capture_prechecks_product_id_created_at_idx" ON "capture_prechecks"("product_id", "created_at");

-- AddForeignKey
ALTER TABLE "capture_prechecks" ADD CONSTRAINT "capture_prechecks_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_prechecks" ADD CONSTRAINT "capture_prechecks_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
