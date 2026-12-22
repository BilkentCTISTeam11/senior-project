-- CreateEnum
CREATE TYPE "CommerceSubmerchantState" AS ENUM ('SUBMITTING', 'RECONCILING', 'ACTIVE');

-- AlterTable
ALTER TABLE "commerce_payment_attempts" ADD COLUMN     "hosted_payload" TEXT,
ADD COLUMN     "token_digest" TEXT;

-- CreateTable
CREATE TABLE "commerce_submerchants" (
    "vendor_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "legal_type" TEXT NOT NULL,
    "state" "CommerceSubmerchantState" NOT NULL DEFAULT 'SUBMITTING',
    "provider_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_submerchants_pkey" PRIMARY KEY ("vendor_id","account_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_submerchants_account_id_external_id_key" ON "commerce_submerchants"("account_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_payment_attempts_account_id_token_digest_key" ON "commerce_payment_attempts"("account_id", "token_digest");

ALTER TABLE commerce_payment_attempts ADD CONSTRAINT commerce_hosted_payload_pair CHECK (
    (hosted_payload IS NULL AND token_digest IS NULL)
    OR (hosted_payload IS NOT NULL AND token_digest IS NOT NULL AND token_digest ~ '^[a-f0-9]{64}$')
);
ALTER TABLE commerce_payment_attempts ADD CONSTRAINT commerce_awaiting_buyer_has_payload CHECK (
    state <> 'AWAITING_BUYER' OR hosted_payload IS NOT NULL
);
ALTER TABLE commerce_submerchants ADD CONSTRAINT commerce_active_submerchant_has_key CHECK (
    (state = 'ACTIVE') = (provider_key IS NOT NULL)
);
ALTER TABLE commerce_submerchants ADD CONSTRAINT commerce_submerchant_legal_type CHECK (
    legal_type IN ('PERSONAL', 'PRIVATE_COMPANY', 'LIMITED_OR_JOINT_STOCK_COMPANY')
);
