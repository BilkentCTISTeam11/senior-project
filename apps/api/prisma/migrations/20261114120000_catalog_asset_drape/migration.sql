-- CV2-24 step 4c: per-asset drape metadata and the folded model of duvets and bedspreads (spec CV2-24 §5a.1, architect review F5/F6).
-- Additive: nullable columns on assets_3d, no backfill, no rewrite, no new table or enum. Written only by the catalogue importer.
-- Every double precision range check also rejects NaN and +/-Infinity explicitly (as 20261027190000_catalog_recess_metadata).
SET LOCAL lock_timeout = '5s';
ALTER TABLE assets_3d ADD COLUMN drape_version SMALLINT;
ALTER TABLE assets_3d ADD COLUMN drape_side DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN drape_foot DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN drape_down DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN drape_ref_w DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN drape_ref_l DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN fold_glb_url TEXT;
ALTER TABLE assets_3d ADD COLUMN fold_mobile_glb_url TEXT;
ALTER TABLE assets_3d ADD COLUMN fold_bounds_width DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN fold_bounds_depth DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN fold_bounds_height DOUBLE PRECISION;
ALTER TABLE assets_3d ADD COLUMN fold_triangle_count INTEGER;
ALTER TABLE assets_3d ADD COLUMN fold_file_size INTEGER;

-- The six drape columns are all null or all non-null.
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_drape_all_or_none_check
  CHECK (num_nonnulls(drape_version, drape_side, drape_foot, drape_down, drape_ref_w, drape_ref_l) IN (0, 6));
-- version >= 1, 0 <= side, foot <= 0.15, 0 < down <= 0.6, 0.5 <= ref <= 2.5, all finite.
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_drape_range_check
  CHECK (drape_version IS NULL OR (
    drape_version >= 1
    AND drape_side <> 'NaN'::float8 AND drape_side <> 'Infinity'::float8 AND drape_side <> '-Infinity'::float8 AND drape_side >= 0 AND drape_side <= 0.15
    AND drape_foot <> 'NaN'::float8 AND drape_foot <> 'Infinity'::float8 AND drape_foot <> '-Infinity'::float8 AND drape_foot >= 0 AND drape_foot <= 0.15
    AND drape_down <> 'NaN'::float8 AND drape_down <> 'Infinity'::float8 AND drape_down <> '-Infinity'::float8 AND drape_down > 0 AND drape_down <= 0.6
    AND drape_ref_w <> 'NaN'::float8 AND drape_ref_w <> 'Infinity'::float8 AND drape_ref_w <> '-Infinity'::float8 AND drape_ref_w >= 0.5 AND drape_ref_w <= 2.5
    AND drape_ref_l <> 'NaN'::float8 AND drape_ref_l <> 'Infinity'::float8 AND drape_ref_l <> '-Infinity'::float8 AND drape_ref_l >= 0.5 AND drape_ref_l <= 2.5));
-- The hem hangs inside the model: down is smaller than the measured model height when the bounds are known.
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_drape_down_height_check
  CHECK (drape_down IS NULL OR bounds_height IS NULL OR drape_down < bounds_height);
-- The seven fold columns are all null or all non-null, and a fold needs the drape columns.
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_fold_all_or_none_check
  CHECK (num_nonnulls(fold_glb_url, fold_mobile_glb_url, fold_bounds_width, fold_bounds_depth, fold_bounds_height, fold_triangle_count, fold_file_size) IN (0, 7));
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_fold_needs_drape_check
  CHECK (fold_glb_url IS NULL OR drape_version IS NOT NULL);
-- 0 < fold bounds <= 2.5 (finite), triangle count > 0, file size > 0, non-empty urls.
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_fold_range_check
  CHECK (fold_glb_url IS NULL OR (
    length(fold_glb_url) > 0 AND length(fold_mobile_glb_url) > 0
    AND fold_bounds_width <> 'NaN'::float8 AND fold_bounds_width <> 'Infinity'::float8 AND fold_bounds_width > 0 AND fold_bounds_width <= 2.5
    AND fold_bounds_depth <> 'NaN'::float8 AND fold_bounds_depth <> 'Infinity'::float8 AND fold_bounds_depth > 0 AND fold_bounds_depth <= 2.5
    AND fold_bounds_height <> 'NaN'::float8 AND fold_bounds_height <> 'Infinity'::float8 AND fold_bounds_height > 0 AND fold_bounds_height <= 2.5
    AND fold_triangle_count > 0 AND fold_file_size > 0));
