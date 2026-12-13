CREATE TYPE "CommerceFulfillmentMode" AS ENUM ('STOCKED', 'MADE_TO_ORDER');

ALTER TABLE commerce_approvals
  ADD COLUMN fulfillment_mode "CommerceFulfillmentMode" NOT NULL DEFAULT 'STOCKED';

ALTER TABLE commerce_order_lines
  ADD COLUMN fulfillment_mode "CommerceFulfillmentMode" NOT NULL DEFAULT 'STOCKED';

ALTER TABLE commerce_checkouts
  ADD COLUMN made_to_order_consent_version INTEGER,
  ADD COLUMN made_to_order_consented_at TIMESTAMP(3),
  ADD CONSTRAINT commerce_checkouts_made_to_order_consent_check CHECK (
    (made_to_order_consent_version IS NULL AND made_to_order_consented_at IS NULL)
    OR (made_to_order_consent_version IS NOT NULL AND made_to_order_consent_version > 0 AND made_to_order_consented_at IS NOT NULL)
  );
