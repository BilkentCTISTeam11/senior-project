CREATE TYPE "CommerceClaimRefundProposalKind" AS ENUM ('FULL', 'PARTIAL');

CREATE TABLE "commerce_claim_refund_proposals" (
    "claim_id" TEXT NOT NULL,
    "kind" "CommerceClaimRefundProposalKind" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "limit_minor" BIGINT NOT NULL,
    "request_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "commerce_claim_refund_proposals_pkey" PRIMARY KEY ("claim_id"),
    CONSTRAINT "commerce_claim_refund_proposals_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "commerce_order_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "commerce_claim_refund_proposals_amount_check" CHECK (
        "amount_minor" > 0 AND "limit_minor" > 0 AND
        (("kind" = 'FULL' AND "amount_minor" = "limit_minor") OR ("kind" = 'PARTIAL' AND "amount_minor" < "limit_minor"))
    )
);
