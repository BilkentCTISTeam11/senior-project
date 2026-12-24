-- OC-42: a set may hold the same product several times, one row per placed piece (four cushions are four rows).
-- No data changes; the two plain indexes on bundle_members stay. Rollback: prisma/rollbacks/20261225090000_oc42_repeated_set_members.sql
SET LOCAL lock_timeout = '10s';
DROP INDEX "bundle_members_bundle_product_id_member_product_id_key";
