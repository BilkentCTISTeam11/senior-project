-- M9-1a part 1b (§5): the on-device detector model registry. Additive: a new enum and an empty table, written only by the register
-- CLI (src/scripts/detector-register.ts). The CHECKs and the partial unique index cannot be expressed in schema.prisma.
CREATE TYPE "DetectorModelLicence" AS ENUM ('INTERNAL_TEST_ONLY', 'CLEARED');

CREATE TABLE "detector_models" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "storage_key" TEXT NOT NULL,
    "class_order_sha256" TEXT NOT NULL,
    "labels_count" INTEGER NOT NULL,
    "run_id" TEXT NOT NULL,
    "training_export" TEXT NOT NULL,
    "licence_status" "DetectorModelLicence" NOT NULL DEFAULT 'INTERNAL_TEST_ONLY',
    "active" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "detector_models_pkey" PRIMARY KEY ("id"),
    -- The version is part of the storage key and of the phone's cache path (architect review finding 6).
    CONSTRAINT "detector_models_version_format" CHECK ("version" ~ '^[a-z0-9][a-z0-9.-]{0,63}$'),
    CONSTRAINT "detector_models_sha256_format" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "detector_models_class_order_sha256_format" CHECK ("class_order_sha256" ~ '^[0-9a-f]{64}$'),
    -- The phone refuses archives over 64 MB (§6.3), so the registry does too.
    CONSTRAINT "detector_models_bytes_range" CHECK ("bytes" > 0 AND "bytes" <= 67108864),
    CONSTRAINT "detector_models_labels_count_positive" CHECK ("labels_count" > 0),
    CONSTRAINT "detector_models_storage_key_shape" CHECK ("storage_key" = 'models/detector/' || "version" || '.aar')
);

CREATE UNIQUE INDEX "detector_models_version_key" ON "detector_models"("version");

CREATE UNIQUE INDEX "detector_models_storage_key_key" ON "detector_models"("storage_key");

-- At most one active model: the download endpoint serves exactly that row.
CREATE UNIQUE INDEX "detector_models_one_active" ON "detector_models" ("active") WHERE "active";
