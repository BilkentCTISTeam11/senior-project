-- M9-4 P1a scan-to-editor matcher (docs/tasks/mobile/M9-4-scan-to-editor-matcher-worker.md §3.3, §3.4). Additive: two new tables,
-- nothing else is touched. The matcher is off by default (ROOM_MATCH_ENABLED), so both tables stay empty until it is enabled.
-- Reviewed rollback: prisma/rollbacks/20261114120000_room_match_runs.sql.
-- No role or grant is created here (roles are cluster-level and hold passwords): the matcher's own database role is made by
-- infra/matcher-db-role.sql, which the operator runs once.
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "room_match_runs" (
    "id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "pass" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "doc_hash" TEXT NOT NULL,
    "crop_hash" TEXT NOT NULL,
    "matcher_version" TEXT NOT NULL,
    "catalogue_version" TEXT,
    "params" JSONB,
    "proposal" JSONB,
    "counts" JSONB,
    "error_code" TEXT,
    "decisions" JSONB NOT NULL DEFAULT '{}',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "room_match_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_match_runs_pass_check" CHECK ("pass" IN ('SIZE', 'PHOTO')),
    CONSTRAINT "room_match_runs_status_check" CHECK ("status" IN ('QUEUED', 'RUNNING', 'READY', 'PARTIAL', 'FAILED', 'SUPERSEDED')),
    -- A SIZE run never looks at crops (§3.2: its crop hash is the literal "none").
    CONSTRAINT "room_match_runs_size_crop_check" CHECK ("pass" <> 'SIZE' OR "crop_hash" = 'none'),
    -- The proposal holds ids, scores and room-local numbers only; 256 KB at most (§3.3).
    CONSTRAINT "room_match_runs_proposal_size_check" CHECK ("proposal" IS NULL OR octet_length("proposal"::text) <= 262144),
    CONSTRAINT "room_match_runs_proposal_ready_check" CHECK ("status" NOT IN ('READY', 'PARTIAL') OR "proposal" IS NOT NULL),
    CONSTRAINT "room_match_runs_decisions_object_check" CHECK (jsonb_typeof("decisions") = 'object'),
    -- Codes only (ROOM_MATCH_ERROR_CODES), never free text that could carry a path or an id.
    CONSTRAINT "room_match_runs_error_code_check" CHECK ("error_code" IS NULL OR "error_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
    CONSTRAINT "room_match_runs_attempts_check" CHECK ("attempts" >= 0)
);

-- CreateTable
CREATE TABLE "product_image_vectors" (
    "image_id" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "vec" vector(768) NOT NULL,
    "lab" REAL[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_image_vectors_pkey" PRIMARY KEY ("image_id","model","revision"),
    CONSTRAINT "product_image_vectors_lab_check" CHECK ("lab" IS NULL OR array_length("lab", 1) = 3)
);

-- CreateIndex
CREATE INDEX "room_match_runs_room_id_created_at_idx" ON "room_match_runs"("room_id", "created_at");

-- CreateIndex: the run identity. A duplicate enqueue (same document, crop set and matcher version) is one row, whatever Redis keeps.
CREATE UNIQUE INDEX "room_match_runs_room_id_pass_doc_hash_crop_hash_matcher_ver_key" ON "room_match_runs"("room_id", "pass", "doc_hash", "crop_hash", "matcher_version");

-- Partial index (raw SQL, kept out of schema.prisma): the matcher sweep looks for runs stuck QUEUED or RUNNING.
CREATE INDEX "room_match_runs_open_idx" ON "room_match_runs"("updated_at") WHERE "status" IN ('QUEUED', 'RUNNING');

-- HNSW index (raw SQL; Prisma has no index type for it, and it ignores partial indexes, so the migration-drift check stays clean):
-- the cross-category "show all" nearest-neighbour search (§3.4). It is partial on the model so one index never mixes embedding
-- spaces; a query must repeat `model = 'siglip2-base'` and filter the revision itself, and may then return fewer rows than asked.
-- A new model gets its own index in its own migration. The per-category ranking reads the rows of a product directly.
CREATE INDEX "product_image_vectors_siglip2_base_hnsw_idx" ON "product_image_vectors" USING hnsw ("vec" vector_cosine_ops) WHERE "model" = 'siglip2-base';

-- AddForeignKey
ALTER TABLE "room_match_runs" ADD CONSTRAINT "room_match_runs_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_match_runs" ADD CONSTRAINT "room_match_runs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_image_vectors" ADD CONSTRAINT "product_image_vectors_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "product_images"("id") ON DELETE CASCADE ON UPDATE CASCADE;
