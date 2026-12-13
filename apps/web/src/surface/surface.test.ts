import { describe, expect, it } from 'vitest';
import { LEGACY_SURFACE_CONFIG, parseSurfaceHosts, resolveSurface, surfaceUrl } from './surface';

const PROD = 'partner=partner.renoda.app;admin=admin.renoda.app;app=m.renoda.app;consumer=renoda.app;default=consumer';
/** Stage 1 of the rollout (subdomains-partner-admin.md 4.3): only the new hosts are split, everything else stays `all`. */
const DARK_LAUNCH = 'partner=partner.renoda.app;admin=admin.renoda.app;default=all';

const at = (hostname: string, protocol = 'https:', port = '') => ({ hostname, protocol, port });

describe('parseSurfaceHosts / resolveSurface', () => {
  it.each([undefined, null, '', '   '])('flag unset (%j): every host is `all`, as before the split', (raw) => {
    const config = parseSurfaceHosts(raw);
    expect(config).toBe(LEGACY_SURFACE_CONFIG);
    for (const host of ['renoda.app', 'partner.renoda.app', 'admin.renoda.app', 'm.renoda.app', 'localhost', 'unknown.example'])
      expect(resolveSurface(host, config)).toBe('all');
  });

  it('maps each listed host to its surface (the same map as infra/Caddyfile.tunnel)', () => {
    const config = parseSurfaceHosts(PROD);
    expect(resolveSurface('renoda.app', config)).toBe('consumer');
    expect(resolveSurface('partner.renoda.app', config)).toBe('partner');
    expect(resolveSurface('admin.renoda.app', config)).toBe('admin');
    expect(resolveSurface('m.renoda.app', config)).toBe('app');
  });

  it('an unlisted host gets `default`; with no `default` (or `default=all`) that is today\'s behaviour', () => {
    expect(resolveSurface('www.renoda.app', parseSurfaceHosts(PROD))).toBe('consumer');
    expect(resolveSurface('renoda.app', parseSurfaceHosts(DARK_LAUNCH))).toBe('all');
    expect(resolveSurface('m.renoda.app', parseSurfaceHosts(DARK_LAUNCH))).toBe('all');
    expect(resolveSurface('unknown.example', parseSurfaceHosts('admin=admin.renoda.app'))).toBe('all');
  });

  it('ignores case, a trailing dot, the port and surrounding spaces', () => {
    const config = parseSurfaceHosts(' Partner = Partner.Localhost ; ADMIN=admin.localhost. ; default = ALL ');
    expect(resolveSurface('partner.localhost:5173', config)).toBe('partner');
    expect(resolveSurface('PARTNER.LOCALHOST', config)).toBe('partner');
    expect(resolveSurface('admin.localhost.', config)).toBe('admin');
    expect(resolveSurface('localhost', config)).toBe('all');
  });

  it('takes several hosts for one surface', () => {
    const config = parseSurfaceHosts('admin=admin.renoda.app,admin.localhost');
    expect(resolveSurface('admin.localhost', config)).toBe('admin');
    expect(config.hostOf.admin).toBe('admin.renoda.app');
  });

  it('drops what it cannot read instead of guessing a surface', () => {
    const config = parseSurfaceHosts(
      'vendor=partner.renoda.app;admin=https://admin.renoda.app;partner=*.renoda.app;partner;=x;default=nonsense;consumer=renoda.app/path',
    );
    expect(config.hosts.size).toBe(0);
    expect(config.fallback).toBe('all');
  });

  it('a host claimed by two surfaces belongs to neither (it gets the default)', () => {
    const config = parseSurfaceHosts('admin=shared.renoda.app;partner=shared.renoda.app;partner=partner.renoda.app;default=consumer');
    expect(resolveSurface('shared.renoda.app', config)).toBe('consumer');
    expect(resolveSurface('partner.renoda.app', config)).toBe('partner');
    expect(config.hostOf.admin).toBeUndefined();
    expect(config.hostOf.partner).toBe('partner.renoda.app');
  });

  it('`all` cannot be given a host', () => {
    expect(parseSurfaceHosts('all=renoda.app').hosts.size).toBe(0);
  });
});

describe('surfaceUrl', () => {
  it('flag unset: always the in-app path', () => {
    expect(surfaceUrl('partner', '/register/vendor', LEGACY_SURFACE_CONFIG, at('renoda.app'))).toBe('/register/vendor');
  });

  it('on the `all` and `app` surfaces (they serve every page): the in-app path', () => {
    expect(surfaceUrl('partner', '/', parseSurfaceHosts(DARK_LAUNCH), at('renoda.app'))).toBe('/');
    expect(surfaceUrl('admin', '/admin', parseSurfaceHosts(PROD), at('m.renoda.app'))).toBe('/admin');
  });

  it('to the surface the page is already on: the in-app path', () => {
    expect(surfaceUrl('partner', '/vendor', parseSurfaceHosts(PROD), at('partner.renoda.app'))).toBe('/vendor');
  });

  it('to another split surface: an absolute URL on its host, same scheme and port', () => {
    const config = parseSurfaceHosts(PROD);
    expect(surfaceUrl('partner', '/', config, at('renoda.app'))).toBe('https://partner.renoda.app/');
    expect(surfaceUrl('consumer', 'p/sofa', config, at('partner.renoda.app'))).toBe('https://renoda.app/p/sofa');
    const local = parseSurfaceHosts('consumer=localhost;partner=partner.localhost;default=consumer');
    expect(surfaceUrl('partner', '/login?lng=tr', local, at('localhost', 'http:', '5173'))).toBe('http://partner.localhost:5173/login?lng=tr');
  });

  it('a target with no host in the map: the in-app path', () => {
    expect(surfaceUrl('admin', '/admin', parseSurfaceHosts('partner=partner.renoda.app;default=consumer'), at('renoda.app'))).toBe('/admin');
  });

  it('outside a browser: the in-app path', () => {
    expect(surfaceUrl('partner', '/', parseSurfaceHosts(PROD), undefined)).toBe('/');
  });
});
