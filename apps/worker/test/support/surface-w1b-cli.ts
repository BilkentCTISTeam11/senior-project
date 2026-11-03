/**
 * CV2-16b1b runner helper: the surface CLI with the W1b FIXTURE set (the real W1b set stays unpinned until the owner's fetch), for the
 * runner's kill-switch steps around the Playwright phases. Only `deactivate | reactivate --wave` on the `scratch` profile (a
 * `keyif_cv216_scratch_<8 hex>` database, enforced by the profile itself); anything else is refused before the fixture is built.
 *
 *   node --import tsx test/support/surface-w1b-cli.ts deactivate|reactivate
 *   node --import tsx test/support/surface-w1b-cli.ts objects <absolute new dir>   (no database: writes the fixture objects for the
 *     Playwright phase, which serves them in place of the CDN: the local dev bucket's public policy does not publish catalog/surfaces/*)
 */
import { run } from '../../src/catalog-import/cli.js';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { buildSurfaceFixture, writeSurfaceFixtureObjects } from './surface-fixtures.js';

const mode = process.argv[2];
if (mode === 'objects') {
  const dir = process.argv[3] ?? '';
  if (!isAbsolute(dir) || existsSync(dir)) throw new Error('invalid_arguments');
  writeSurfaceFixtureObjects(await buildSurfaceFixture(), dir);
  process.exit(0);
}
if (mode !== 'deactivate' && mode !== 'reactivate') throw new Error('invalid_arguments');
if (!/^keyif_cv216_scratch_[0-9a-f]{8}$/.test(process.env.CATALOG_IMPORT_SCRATCH_DB ?? ''))
  throw new Error('unexpected_target');
const { loaded } = await buildSurfaceFixture();
const sha = loaded.setSha256;
process.exitCode = await run(
  [
    mode,
    '--kind',
    'surface',
    '--set',
    'w1b',
    '--profile',
    'scratch',
    '--wave',
    '--plan-sha256',
    sha,
    '--ack',
    sha.slice(0, 12),
    '--yes',
  ],
  process.env as Record<string, string>,
  { surfaceSet: loaded },
);
