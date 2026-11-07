-- CV2-04g S1 (spec docs/tasks/catalog/CV2-04g-recessed-ceiling-spot.md §8): allow the flange shape CIRCLE next to RECTANGLE for
-- recessed ceiling spots. Additive: the two CHECKs of 20261027190000_catalog_recess_metadata are replaced by wider ones, no row
-- is read or rewritten (every existing row is NULL or RECTANGLE and keeps satisfying them). The positive-depth check is written
-- with COALESCE so a NULL shape can never pass it.
SET LOCAL lock_timeout = '10s';

ALTER TABLE assets_3d DROP CONSTRAINT assets_3d_recess_shape_check;
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_recess_shape_check
  CHECK (recess_shape IS NULL OR recess_shape IN ('RECTANGLE', 'CIRCLE'));

ALTER TABLE assets_3d DROP CONSTRAINT assets_3d_recess_positive_shape_check;
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_recess_positive_shape_check
  CHECK (recess_depth IS NULL OR recess_depth <= 0 OR COALESCE(recess_shape, '') IN ('RECTANGLE', 'CIRCLE'));
