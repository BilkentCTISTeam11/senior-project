-- S6: owner-approved TRY prices for the four vendor plans. Existing plan IDs and assignments stay the same.
-- INVERSE: Restore the previous price of each of the four canonical rows from the pre-deploy backup.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

UPDATE "plan_definitions" AS p
SET "price" = v."price"
FROM (VALUES
-- vendor_try:begin
('vendor_pro_monthly', 2499),
('vendor_pro_annual', 24990),
('vendor_business_monthly', 7599),
('vendor_business_annual', 75990)
-- vendor_try:end
) AS v("code", "price")
WHERE p."code" = v."code" AND p."audience" = 'VENDOR' AND p."currency" = 'TRY';
