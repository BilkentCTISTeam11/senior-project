// @vitest-environment jsdom
// P3-8a Rev 3 slice R3-9: /dev/building-perf is a development-only route. It is registered with a literal `import.meta.env.DEV ?`
// guard in router.tsx, which Vite replaces by `false` in a production build, so the factory and its lazy chunk are dropped there.
import { afterEach, describe, expect, it, vi } from 'vitest';
import routerSource from '../router.tsx?raw';
import { buildingPerfRoutes, PERF_PATH } from './buildingPerfRoutes';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function routePaths(dev: boolean): Promise<string[]> {
  vi.stubEnv('DEV', dev);
  vi.resetModules();
  const { router } = await import('../router');
  const paths = router.routes.map((r) => r.path ?? '(layout)');
  router.dispose();
  return paths;
}

describe('the dev-only perf route', () => {
  it('the factory returns one top-level route at /dev/building-perf with a lazy component', () => {
    const routes = buildingPerfRoutes();
    expect(routes).toHaveLength(1);
    expect(routes[0]!.path).toBe('/dev/building-perf');
    expect(PERF_PATH).toBe('/dev/building-perf');
    expect(typeof routes[0]!.lazy).toBe('function');
  });

  it('is in the route table of a development build, outside the app shell', async () => {
    expect(await routePaths(true)).toContain('/dev/building-perf');
  }, 30_000); // imports the whole router: slow on a loaded machine

  it('is absent from the route table when import.meta.env.DEV is false (every production build)', async () => {
    const paths = await routePaths(false);
    expect(paths).not.toContain('/dev/building-perf');
    expect(paths.some((p) => p.includes('dev/'))).toBe(false);
  }, 30_000);

  it('is registered with the literal DEV guard Vite folds away, and nothing else mentions the page in router.tsx', () => {
    expect(routerSource).toMatch(/\.\.\.\(import\.meta\.env\.DEV \? buildingPerfRoutes\(\) : \[\]\)/);
    const mentions = routerSource.split('\n').filter((l) => !l.trim().startsWith('//') && /buildingPerf|BuildingPerf/.test(l));
    expect(mentions).toHaveLength(2); // the import of the factory and the guarded spread
    expect(mentions.some((l) => /^import \{ buildingPerfRoutes \} from '\.\/buildings\/buildingPerfRoutes';$/.test(l))).toBe(true);
    expect(routerSource).not.toMatch(/BuildingPerfPage/); // the lazy import lives inside the factory only
  });
});
