-- CV2-16a M1 (release W0a): two fixture types for lights that emit as a flat panel (troffer, LED panel) or a linear body
-- (batten, slot, linear suspended/recessed, LED profile). Forward-only; nothing in this file uses the new values
-- (PostgreSQL forbids using an enum value in the transaction that added it). The retype of existing rows is M3 (W0b).
-- INVERSE: none. Enum values cannot be dropped; they stay harmlessly. Before any API image older than CV2-16a is deployed,
-- no row may hold them (the M3/W0b inverse sets every PANEL/LINEAR product and rule default back to NONE).
SET LOCAL lock_timeout = '10s';

ALTER TYPE "FixtureType" ADD VALUE IF NOT EXISTS 'PANEL';
ALTER TYPE "FixtureType" ADD VALUE IF NOT EXISTS 'LINEAR';
