CREATE TYPE "CommerceClaimInspectionOutcome" AS ENUM ('NO_VISIBLE_ISSUE', 'DAMAGED', 'INCOMPLETE');

CREATE TABLE "commerce_claim_inspections" (
    "claim_id" TEXT NOT NULL,
    "outcome" "CommerceClaimInspectionOutcome" NOT NULL,
    "request_key" TEXT NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by_id" TEXT,
    CONSTRAINT "commerce_claim_inspections_pkey" PRIMARY KEY ("claim_id"),
    CONSTRAINT "commerce_claim_inspections_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "commerce_order_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "commerce_claim_inspections_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "commerce_claim_inspections_recorded_by_id_idx" ON "commerce_claim_inspections"("recorded_by_id");
