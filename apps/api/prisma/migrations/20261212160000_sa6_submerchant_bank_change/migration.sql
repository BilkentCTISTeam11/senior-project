CREATE TYPE "CommerceSubmerchantBankChangeState" AS ENUM ('DISPATCHING', 'VERIFIED');

CREATE TABLE commerce_submerchant_bank_changes (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 16 AND 128),
  enrollment_digest TEXT NOT NULL CHECK (enrollment_digest ~ '^[a-f0-9]{64}$'),
  target_digest TEXT NOT NULL CHECK (target_digest ~ '^[a-f0-9]{64}$'),
  profile_digest TEXT NOT NULL CHECK (profile_digest ~ '^[a-f0-9]{64}$'),
  conversation_id TEXT NOT NULL,
  state "CommerceSubmerchantBankChangeState" NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verified_at TIMESTAMP(3),
  CONSTRAINT commerce_bank_changes_verified_at_check CHECK ((state = 'VERIFIED') = (verified_at IS NOT NULL)),
  CONSTRAINT commerce_bank_changes_request_key UNIQUE (vendor_id, account_id, request_key),
  CONSTRAINT commerce_bank_changes_conversation_key UNIQUE (account_id, conversation_id),
  CONSTRAINT commerce_bank_changes_submerchant_fkey FOREIGN KEY (vendor_id, account_id)
    REFERENCES commerce_submerchants (vendor_id, account_id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX commerce_bank_changes_unresolved_vendor_key ON commerce_submerchant_bank_changes (vendor_id)
  WHERE state = 'DISPATCHING';
