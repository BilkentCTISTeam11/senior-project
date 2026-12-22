-- S6-3 (docs/tasks/plans/S6-00-plans-credits.md §4.2, §4.5): the counted placements of each design, so the plan's
-- total-placements limit is a SUM. Expand only: one added column with a constant default (no table rewrite).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "designs" ADD COLUMN "placement_count" INTEGER NOT NULL DEFAULT 0;

-- Backfill. The exact value (`countedPlacements` of @keyif/scene-engine: exempt default spots up to the room's cap, matcher
-- items, a kitchen run counted once) is not expressible in SQL, so the denormalised `item_count` is used: an upper bound of
-- the counted value. The next save of a design writes the exact value. The checks never trust this column for the design
-- being saved (its `before` is counted from its stored scene) and refuse only growth, so an overcount here can at most
-- refuse adding items in another design while the user's stored total is near the limit.
UPDATE "designs" SET "placement_count" = "item_count" WHERE "item_count" <> 0;
