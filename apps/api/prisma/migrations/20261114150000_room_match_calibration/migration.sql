-- M9-4 P1d (docs/tasks/mobile/M9-4-P1d-calibration-spec.md 3). Additive: two new tables, nothing else is touched. Both stay empty until
-- ROOM_MATCH_CALIBRATION_ENABLED is on and the owner labels objects. Reviewed rollback: prisma/rollbacks/20261114150000_room_match_calibration.sql.
-- No grant is made: the matcher's database role has no access to these tables (infra/matcher-db-role.sql names its tables explicitly).
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "room_match_calibration_labels" (
    "id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "labeller_id" TEXT,
    "run_id" TEXT NOT NULL,
    "matcher_version" TEXT NOT NULL,
    "catalogue_version" TEXT,
    "embedder" TEXT,
    "pass" TEXT NOT NULL,
    "captured_id" TEXT NOT NULL,
    "group_id" TEXT,
    "category" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "basis" TEXT NOT NULL,
    "appearance_scored" BOOLEAN NOT NULL,
    "fits" BOOLEAN NOT NULL,
    "approximate" BOOLEAN NOT NULL,
    "tier" TEXT NOT NULL,
    "components" JSONB,
    "size_delta_cm" JSONB,
    "label" TEXT NOT NULL,
    "labelled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_match_calibration_labels_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_match_calibration_labels_label_check" CHECK ("label" IN ('SAME', 'SIMILAR', 'DIFFERENT', 'SKIP')),
    CONSTRAINT "room_match_calibration_labels_pass_check" CHECK ("pass" IN ('SIZE', 'PHOTO')),
    CONSTRAINT "room_match_calibration_labels_basis_check" CHECK ("basis" IN ('photo', 'size')),
    CONSTRAINT "room_match_calibration_labels_rank_check" CHECK ("rank" BETWEEN 1 AND 3),
    CONSTRAINT "room_match_calibration_labels_score_check" CHECK ("score" >= 0 AND "score" <= 1),
    -- Derived numbers only: small objects, never free text or a blob.
    CONSTRAINT "room_match_calibration_labels_components_check" CHECK ("components" IS NULL OR (jsonb_typeof("components") = 'object' AND octet_length("components"::text) <= 2048)),
    CONSTRAINT "room_match_calibration_labels_size_delta_check" CHECK ("size_delta_cm" IS NULL OR (jsonb_typeof("size_delta_cm") = 'object' AND octet_length("size_delta_cm"::text) <= 2048))
);

-- CreateTable
CREATE TABLE "room_match_threshold_configs" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "matcher_version" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "evidence" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "created_by" TEXT,
    "approved_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "room_match_threshold_configs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_match_threshold_configs_status_check" CHECK ("status" IN ('PROPOSED', 'APPROVED', 'SUPERSEDED', 'REJECTED')),
    CONSTRAINT "room_match_threshold_configs_params_check" CHECK (jsonb_typeof("params") = 'object' AND octet_length("params"::text) <= 8192),
    CONSTRAINT "room_match_threshold_configs_evidence_check" CHECK (jsonb_typeof("evidence") = 'object' AND octet_length("evidence"::text) <= 65536),
    CONSTRAINT "room_match_threshold_configs_note_check" CHECK ("note" IS NULL OR char_length("note") <= 300),
    CONSTRAINT "room_match_threshold_configs_digest_check" CHECK ("digest" ~ '^[0-9a-f]{64}$')
);

-- CreateIndex
CREATE UNIQUE INDEX "room_match_calibration_labels_run_id_captured_id_product_id_key" ON "room_match_calibration_labels"("run_id", "captured_id", "product_id");
CREATE INDEX "room_match_calibration_labels_matcher_version_family_idx" ON "room_match_calibration_labels"("matcher_version", "family");
CREATE INDEX "room_match_calibration_labels_room_id_idx" ON "room_match_calibration_labels"("room_id");
CREATE INDEX "room_match_threshold_configs_matcher_version_status_idx" ON "room_match_threshold_configs"("matcher_version", "status");

-- One PROPOSED and one APPROVED row per matcher version (a race maps to a 409 in the API).
CREATE UNIQUE INDEX "room_match_threshold_configs_one_proposed_key" ON "room_match_threshold_configs"("matcher_version") WHERE "status" = 'PROPOSED';
CREATE UNIQUE INDEX "room_match_threshold_configs_one_approved_key" ON "room_match_threshold_configs"("matcher_version") WHERE "status" = 'APPROVED';

-- AddForeignKey
ALTER TABLE "room_match_calibration_labels" ADD CONSTRAINT "room_match_calibration_labels_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "room_match_calibration_labels" ADD CONSTRAINT "room_match_calibration_labels_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "room_match_calibration_labels" ADD CONSTRAINT "room_match_calibration_labels_labeller_id_fkey" FOREIGN KEY ("labeller_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "room_match_threshold_configs" ADD CONSTRAINT "room_match_threshold_configs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "room_match_threshold_configs" ADD CONSTRAINT "room_match_threshold_configs_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
