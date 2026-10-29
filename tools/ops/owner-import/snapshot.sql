-- OPS-01b target catalogue snapshot. READ ONLY: the transaction is opened read only and rolled back.
-- Run with: psql -U keyif -d <database> -At -v ON_ERROR_STOP=1 -f - < snapshot.sql > snapshot.json
-- Output: BEGIN, one line of JSON, ROLLBACK. The tool takes the line that starts with `{`. No user data, no secrets.
BEGIN READ ONLY;
SELECT json_build_object(
  'database', current_database(),
  'migrations', (
    SELECT coalesce(json_agg(migration_name ORDER BY migration_name), '[]'::json)
    FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
  ),
  'plans', (
    SELECT coalesce(json_agg(json_build_object(
      'id', id, 'code', code, 'room_quota', room_quota, 'design_quota', design_quota,
      'capture_enabled', capture_enabled, 'ai_allowance', ai_allowance
    ) ORDER BY code), '[]'::json)
    FROM plan_definitions WHERE audience = 'END_USER'
  ),
  'products', (
    SELECT coalesce(json_agg(json_build_object(
      'id', p.id,
      'slug', p.slug,
      'kind', p.kind::text,
      -- The same visibility the design GET uses (designs.service catalogFor): ACTIVE, not taken down, vendor APPROVED.
      'visible', (p.status = 'ACTIVE' AND p.taken_down_at IS NULL AND v.status = 'APPROVED'),
      'assetVersion', (
        SELECT a.version FROM assets_3d a
        WHERE a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED'
        ORDER BY a.version DESC LIMIT 1
      ),
      'hasSurface', EXISTS (SELECT 1 FROM product_surface_specs s WHERE s.product_id = p.id),
      'hasOpening', EXISTS (SELECT 1 FROM product_opening_specs o WHERE o.product_id = p.id),
      'variants', (
        SELECT coalesce(json_agg(json_build_object('id', pv.id, 'name', pv.name) ORDER BY pv.id), '[]'::json)
        FROM product_variants pv WHERE pv.product_id = p.id
      )
    ) ORDER BY p.id), '[]'::json)
    FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
    WHERE p.deleted_at IS NULL
  )
)::text;
ROLLBACK;
