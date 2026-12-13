-- A token recovered from signed notifications occupies the same account namespace as hosted tokens.
CREATE UNIQUE INDEX "commerce_payment_attempts_account_token_reference_key"
ON "commerce_payment_attempts" ("account_id", COALESCE("token_digest", "accepted_token_digest"));
