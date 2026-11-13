import { describe, expect, it } from 'vitest';
import { e2eGuardProblems, e2eTargetProblems } from '../../test/helpers/e2e-guard';

const ISOLATED = { DATABASE_URL: 'postgresql://u:p@localhost:5432/keyif_m9_e2e', S3_BUCKET: 'keyif-m9-e2e', S3_PRIVATE_BUCKET: 'keyif-m9-e2e-private', REDIS_URL: 'redis://localhost:6379/12' };
const DEV = { ...ISOLATED, DATABASE_URL: 'postgresql://u:p@localhost:5432/keyif_m9', S3_BUCKET: 'keyif-m9', S3_PRIVATE_BUCKET: 'keyif-m9-private', REDIS_URL: 'redis://localhost:6379/11' };
const CI_SERVICE = { DATABASE_URL: 'postgresql://u:p@localhost:5432/keyif', S3_BUCKET: 'keyif', S3_PRIVATE_BUCKET: 'keyif-private', REDIS_URL: 'redis://localhost:6379/0' };

describe('e2e guard decisions', () => {
  it('the isolated target has no problems; dev and CI-service targets have', () => {
    expect(e2eTargetProblems(ISOLATED)).toEqual([]);
    expect(e2eTargetProblems(DEV).length).toBeGreaterThanOrEqual(4);
    expect(e2eTargetProblems({ ...ISOLATED, DATABASE_URL: 'nope' })).toContain('DATABASE_URL is not a URL');
  });
  it('global scope: enforced only with the M9 runner flag', () => {
    expect(e2eGuardProblems(DEV, 'global')).toEqual([]);
    expect(e2eGuardProblems(CI_SERVICE, 'global')).toEqual([]);
    expect(e2eGuardProblems({ ...DEV, KEYIF_E2E_REQUIRE_ISOLATED: '1' }, 'global').length).toBeGreaterThan(0);
    expect(e2eGuardProblems({ ...ISOLATED, KEYIF_E2E_REQUIRE_ISOLATED: '1' }, 'global')).toEqual([]);
  });
  it('suite scope: isolated target required, unless CI=true', () => {
    expect(e2eGuardProblems(DEV, 'suite').length).toBeGreaterThan(0);
    expect(e2eGuardProblems(CI_SERVICE, 'suite').length).toBeGreaterThan(0);
    expect(e2eGuardProblems(ISOLATED, 'suite')).toEqual([]);
    expect(e2eGuardProblems({ ...CI_SERVICE, CI: 'true' }, 'suite')).toEqual([]);
    expect(e2eGuardProblems({ ...DEV, CI: 'false' }, 'suite').length).toBeGreaterThan(0);
  });
});
