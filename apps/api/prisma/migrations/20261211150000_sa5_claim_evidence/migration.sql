CREATE TYPE "CommerceClaimEvidenceSide" AS ENUM ('BUYER', 'VENDOR');

CREATE TABLE "commerce_claim_evidence" (
  "id" TEXT PRIMARY KEY,
  "claim_id" TEXT NOT NULL REFERENCES "commerce_order_claims" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "side" "CommerceClaimEvidenceSide" NOT NULL,
  "slot" INTEGER NOT NULL CHECK ("slot" BETWEEN 1 AND 2),
  "request_key" TEXT NOT NULL CHECK ("request_key" ~ '^[A-Za-z0-9._:-]{16,128}$'),
  "fingerprint" TEXT NOT NULL CHECK ("fingerprint" ~ '^[a-f0-9]{64}$'),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "commerce_claim_evidence_claim_id_side_slot_key" ON "commerce_claim_evidence" ("claim_id", "side", "slot");
CREATE UNIQUE INDEX "commerce_claim_evidence_claim_id_side_request_key_key" ON "commerce_claim_evidence" ("claim_id", "side", "request_key");

CREATE TABLE "commerce_claim_evidence_photos" (
  "id" TEXT PRIMARY KEY,
  "evidence_id" TEXT NOT NULL REFERENCES "commerce_claim_evidence" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "position" INTEGER NOT NULL CHECK ("position" BETWEEN 1 AND 3),
  "bytes" BYTEA NOT NULL CHECK (octet_length("bytes") BETWEEN 4 AND 524288 AND substring("bytes" from 1 for 3) = decode('ffd8ff', 'hex'))
);
CREATE UNIQUE INDEX "commerce_claim_evidence_photos_evidence_id_position_key" ON "commerce_claim_evidence_photos" ("evidence_id", "position");
