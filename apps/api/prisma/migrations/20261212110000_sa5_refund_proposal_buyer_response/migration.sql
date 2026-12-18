CREATE TYPE "CommerceClaimRefundDecision" AS ENUM ('ACCEPTED', 'DECLINED');

CREATE TABLE "commerce_claim_refund_proposal_responses" (
    "claim_id" TEXT NOT NULL,
    "decision" "CommerceClaimRefundDecision" NOT NULL,
    "request_key" TEXT NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "commerce_claim_refund_proposal_responses_pkey" PRIMARY KEY ("claim_id"),
    CONSTRAINT "commerce_claim_refund_proposal_responses_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "commerce_claim_refund_proposals"("claim_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
