import { createHostBridgeCore } from '../embed/core';
import { adminToolsForAreas, adminTools, vendorTools } from '../panel/tools';
import { CLEAR_PANEL_STORAGE, createPanelActions, createPanelTrust, isPanelPath, isSameDocumentHistoryUpdate, panelNavigation, panelOpenWindow, panelUrl } from '../panel/model';

import { redirectPanelSystemPath } from '../panel/externalLinks';
import { injectedBootstrap, hostMessageScript, originGuardedScript } from '../embed/bridge';

const origin = 'https://web.example';

it.each(['/vendor', '/vendor/', '/vendor/products/new', '/vendor/product_123?a=1&filter=word%20word', '/vendor?state=approved'])('accepts vendor path %s', (path) => {
  expect(isPanelPath(path, '/vendor')).toBe(true);
  expect(isPanelPath(path, '/admin')).toBe(false);
});
it('accepts admin paths including a trailing slash', () => {
  for (const path of ['/admin', '/admin/', '/admin/settings/policies', '/admin?a=1']) expect(isPanelPath(path, '/admin')).toBe(true);
});
it.each([undefined, [], '', '/', '/administrator', '/vendoritems', '/vendor/..', '/vendor/.', '/vendor/%2e%2e', '/vendor%2f..', '/vendor/a%5cb', '/vendor?x=%2F', '/vendor/\\a', '/vendor/\t', '/vendor/\n', '/vendor?x=\u0000', '/vendor//products', '//evil.example', 'https://web.example/vendor', '/vendor#fragment', '/vendor?x=a/b'])('rejects unsafe path %p', (path) => {
  expect(isPanelPath(path, '/vendor')).toBe(false);
  expect(isPanelPath(path, '/admin')).toBe(false);
});
it('all entry points pass the allowlist', () => {
  for (const tool of vendorTools) expect(isPanelPath(tool.path, '/vendor')).toBe(true);
  for (const tool of adminTools) expect(isPanelPath(tool.path, '/admin')).toBe(true);
});
it('filters admin tools by live areas, including costs available to catalog', () => {
  expect(adminToolsForAreas(undefined)).toEqual([]);
  expect(adminToolsForAreas([])).toEqual([]);
  expect(adminToolsForAreas(['audit']).map((tool) => tool.key)).toEqual(['analytics', 'auditLog']);
  expect(adminToolsForAreas(['content']).map((tool) => tool.key)).toEqual(['categories', 'showcase']);
  expect(adminToolsForAreas(['catalog']).map((tool) => tool.key)).toEqual(['modelReview', 'placement', 'proxyMeshes', 'costs']);
  expect(adminToolsForAreas(['admins']).map((tool) => tool.key)).toEqual(['adminTeam']);
  expect(adminToolsForAreas(['settings']).map((tool) => tool.key)).toEqual(['policies', 'settings', 'plans', 'costs']);
  expect(adminToolsForAreas(['vendors', 'users', 'moderation'])).toEqual([]);
});
it.each(['keyif://admin-panel?path=/admin', 'intent://open', 'javascript:alert(1)', 'blob:https://web.example/1', 'data:text/html,a', 'file:///private/doc', 'about:blank'])('blocks top-frame and window scheme %s', (url) => {
  expect(panelNavigation(url, true, origin, '/vendor')).toBe('block');
  expect(panelOpenWindow(url, origin, '/vendor')).toBe('block');
});
it('trusts the panel prefix and rejects cross-origin subframes', () => {
  expect(panelNavigation(`${origin}/vendor/products`, true, origin, '/vendor')).toBe('allow');
  expect(panelNavigation(`${origin}/admin`, true, origin, '/vendor')).toBe('block');
  expect(panelNavigation(`${origin}/vendoritems`, undefined, origin, '/vendor')).toBe('block');
  expect(panelNavigation('https://other.example/document', true, origin, '/vendor')).toBe('external');
  expect(panelNavigation('https://other.example/document', false, origin, '/vendor')).toBe('block');
  expect(panelNavigation('about:blank', false, origin, '/vendor')).toBe('allow');
  for (const scheme of ['data:', 'blob:', 'file:', 'javascript:']) expect(panelNavigation(`${scheme}a`, false, origin, '/vendor')).toBe('block');
  expect(panelNavigation(`${origin}/signed-document`, false, origin, '/vendor')).toBe('allow');
  expect(panelOpenWindow(`${origin}/vendor/products/new`, origin, '/vendor')).toBe('allow');
  expect(panelOpenWindow('https://other.example/document', origin, '/vendor')).toBe('external');
  expect(panelOpenWindow(`${origin}/login`, origin, '/vendor')).toBe('block');
});
it('allows messages only from the web panel document', () => {
  const trust = createPanelTrust(origin, '/vendor');
  expect(trust.canSend()).toBe(false);
  expect(trust.acceptMessage(`${origin}/vendor`, false)).toBe(false);
  expect(trust.acceptMessage('https://other.example/vendor')).toBe(false);
  expect(trust.acceptMessage(`${origin}/login`)).toBe(false);
  expect(trust.acceptMessage(`${origin}/vendor`)).toBe(true);
  expect(trust.canSend()).toBe(true);
  trust.navigation('https://other.example', true);
  expect(trust.canSend()).toBe(true); // A blocked attempt leaves the trusted main document intact.
  trust.loaded('blob:https://web.example/a');
  expect(trust.canSend()).toBe(false);
  trust.loaded(`${origin}/vendor/products`);
  trust.reset();
  expect(trust.canSend()).toBe(false);
  expect(panelUrl(origin, '/vendor/products', true)).toBe(`${origin}/vendor/products?host=app-web`);
  expect(panelUrl(origin, '/vendor?x=1', true)).toBe(`${origin}/vendor?x=1&host=app-web`);
  expect(CLEAR_PANEL_STORAGE).toContain("localStorage.removeItem('keyif.auth')");
});

function panel(refresh = jest.fn().mockResolvedValue('fresh')) {
  const options = { prefix: '/vendor' as const, send: jest.fn(), refresh, signOut: jest.fn().mockResolvedValue(undefined), reload: jest.fn(), close: jest.fn(), openPassword: jest.fn() };
  return { options, actions: createPanelActions(options) };
}
it('back sends host/back; prefix nav is ignored and any other path closes', async () => {
  const { options, actions } = panel();
  actions.back();
  expect(options.send).toHaveBeenCalledWith({ type: 'host/back' });
  await actions.nav('/vendor/products');
  expect(options.close).not.toHaveBeenCalled();
  for (const path of ['/', '/admin', '/unknown']) await actions.nav(path);
  expect(options.close).toHaveBeenCalledTimes(3);
});
it('login refreshes once, sends a token and reloads; a repeated session-end signs out', async () => {
  const { options, actions } = panel();
  await actions.nav('/login');
  expect(options.refresh).toHaveBeenCalledTimes(1);
  expect(options.send).toHaveBeenCalledWith({ type: 'auth/token', accessToken: 'fresh' });
  expect(options.reload).toHaveBeenCalledTimes(1);
  expect(options.signOut).not.toHaveBeenCalled();
  await actions.nav('/login');
  expect(options.refresh).toHaveBeenCalledTimes(1);
  expect(options.signOut).toHaveBeenCalledTimes(1);
});
it.each([jest.fn().mockResolvedValue(null), jest.fn().mockRejectedValue(new Error('offline'))])('failed login refresh signs out natively', async (refresh) => {
  const { options, actions } = panel(refresh);
  await actions.nav('/login');
  expect(options.signOut).toHaveBeenCalledTimes(1);
  expect(options.reload).not.toHaveBeenCalled();
});
it('coalesces recovery and ignores a completion after unmount', async () => {
  let resolve!: (token: string) => void;
  const { options, actions } = panel(jest.fn(() => new Promise<string>((done) => { resolve = done; })));
  const pending = actions.nav('/login');
  await actions.nav('/login');
  actions.dispose();
  resolve('fresh');
  await pending;
  expect(options.refresh).toHaveBeenCalledTimes(1);
  expect(options.send).not.toHaveBeenCalled();
});

function core(sendTokenOnReady = true) {
  const options = { send: jest.fn(), getToken: jest.fn().mockResolvedValue('valid'), refresh: jest.fn().mockResolvedValue('refreshed'), locale: () => 'en' as const, onReady: jest.fn(), onMessage: jest.fn(), onAuthError: jest.fn(), sendTokenOnReady };
  return { options, bridge: createHostBridgeCore(options) };
}
it('shared core sends fresh token and locale on every ready and parses messages', async () => {
  const { options, bridge } = core();
  await bridge.receive('{"type":"ready"}');
  await bridge.receive({ type: 'ready' });
  expect(options.getToken).toHaveBeenCalledTimes(2);
  expect(options.send.mock.calls).toEqual([[{ type: 'auth/token', accessToken: 'valid' }], [{ type: 'locale', lng: 'en' }], [{ type: 'auth/token', accessToken: 'valid' }], [{ type: 'locale', lng: 'en' }]]);
  await bridge.receive({ type: 'nav', path: '/vendor/products' });
  expect(options.onMessage).toHaveBeenCalledWith({ type: 'nav', path: '/vendor/products' });
  await bridge.receive({ type: 'nav', path: 'https://evil.example' });
  await bridge.receive('{');
  expect(options.onMessage).toHaveBeenCalledTimes(1);
});
it('preserves editor injection mode and native refresh rate limit', async () => {
  const { options, bridge } = core(false);
  await bridge.receive({ type: 'ready' });
  expect(options.onReady).toHaveBeenCalled();
  expect(options.getToken).not.toHaveBeenCalled();
  for (let n = 0; n < 4; n++) await bridge.receive({ type: 'auth/refresh', requestId: `${n}` });
  expect(options.refresh).toHaveBeenCalledTimes(3);
  expect(options.send).toHaveBeenLastCalledWith({ type: 'error', message: 'auth/refresh rate limit exceeded' });
});
it('reports auth failures and drops token delivery from an old document', async () => {
  const { options, bridge } = core();
  options.getToken.mockRejectedValueOnce(new Error('offline'));
  await bridge.receive({ type: 'ready' });
  expect(options.onAuthError).toHaveBeenCalledTimes(1);
  let resolve!: (token: string) => void;
  options.getToken.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const delivery = bridge.receive({ type: 'ready' });
  bridge.reset();
  resolve('old-token');
  await delivery;
  expect(options.send).not.toHaveBeenCalled();
});
it('coalesces auth/refresh requests', async () => {
  const { options, bridge } = core();
  let resolve!: (token: string) => void;
  options.refresh.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const refresh = bridge.receive({ type: 'auth/refresh', requestId: '1' });
  await bridge.receive({ type: 'auth/refresh', requestId: '2' });
  resolve('fresh');
  await refresh;
  expect(options.refresh).toHaveBeenCalledTimes(1);
});

it('Android bare-origin messages need a trusted panel load, including after load start', () => {
  const trust = createPanelTrust(origin, '/vendor');
  expect(trust.acceptMessage(origin)).toBe(false);
  trust.loaded(`${origin}/vendor/products?x=a/b+c#details`);
  expect(trust.acceptMessage(origin)).toBe(true);
  expect(trust.acceptMessage(origin + '/')).toBe(true);
  expect(trust.acceptMessage(`${origin}/login`)).toBe(false);
  expect(trust.acceptMessage(`${origin}/admin`)).toBe(false);
  expect(trust.acceptMessage(`${origin}/vendor/products?x=a/b+c#details`)).toBe(true);
  trust.reset(); // onLoadStart
  expect(trust.canSend()).toBe(false);
  expect(trust.acceptMessage(origin)).toBe(false);
  trust.loaded(`${origin}/vendor/products`);
  expect(trust.canSend()).toBe(true);
});
it.each(['/vendor/settings/password', '/vendor/settings/password/?x=1', '/admin/account/password', '/admin/account/password#form'])('password route %s is native only', async (path) => {
  expect(isPanelPath(path, '/vendor')).toBe(false);
  expect(isPanelPath(path, '/admin')).toBe(false);
  const { options, actions } = panel();
  await actions.nav(path);
  expect(options.openPassword).toHaveBeenCalledTimes(1);
  expect(options.refresh).not.toHaveBeenCalled();
});
it('all token/bootstrap/clear scripts have exact-origin guards, and panel bootstrap has no token', () => {
  const panel = injectedBootstrap({ locale: 'en' }, origin);
  expect(panel).not.toContain('accessToken');
  for (const script of [panel, injectedBootstrap({ locale: 'en', accessToken: 'secret' }, origin), hostMessageScript({ type: 'auth/token', accessToken: 'secret' }, origin), originGuardedScript(origin, CLEAR_PANEL_STORAGE)]) {
    expect(script).toContain(`if (location.origin === ${JSON.stringify(origin)})`);
  }
});
it.each(['keyif://vendor-panel?path=%2Fvendor%3Fx%3Devil', 'https://app.example/vendor-panel/?path=evil', '/vendor-panel?path=evil', 'exp://localhost:8081/--/vendor-panel?title=evil'])('external link %s opens only the vendor root', (path) => {
  expect(redirectPanelSystemPath(path)).toBe('/vendor-panel?path=%2Fvendor');
});
it('sanitizes admin links while preserving unrelated external links', () => {
  expect(redirectPanelSystemPath('keyif://admin-panel?path=/admin/settings&x=1')).toBe('/admin-panel?path=%2Fadmin');
  for (const path of ['keyif://messages/thread', 'keyif://auth/login?returnTo=/vendor-panel', '/vendor-panel-other']) expect(redirectPanelSystemPath(path)).toBe(path);
});
it('guards renoda:// panel links the same way and passes a capture link through unchanged (P3-2i)', () => {
  expect(redirectPanelSystemPath('renoda://admin-panel?path=/admin/settings&x=1')).toBe('/admin-panel?path=%2Fadmin');
  expect(redirectPanelSystemPath('renoda://vendor-panel?path=%2Fvendor%3Fx%3Devil')).toBe('/vendor-panel?path=%2Fvendor');
  const capture = 'renoda://rooms/capture?mode=home&place=11111111-1111-4111-8111-111111111111';
  expect(redirectPanelSystemPath(capture)).toBe(capture);
});

it('treats Android in-page history updates as the same document, never a real load', () => {
  expect(isSameDocumentHistoryUpdate('android', { loading: false })).toBe(true);
  expect(isSameDocumentHistoryUpdate('android', { loading: true })).toBe(false);
  expect(isSameDocumentHistoryUpdate('ios', { loading: false })).toBe(false);
  expect(isSameDocumentHistoryUpdate('android', {})).toBe(false);
});

it('lists each vendor web page once', () => {
  const paths = vendorTools.map((tool) => tool.path);
  expect(new Set(paths).size).toBe(paths.length);
});

describe('building scope (P3-8a R3-8: /embed/building/:id)', () => {
  const prefix = '/embed/building/b1' as const;
  it('trusts that building\'s page (and its query), not another building, a home embed or a panel', () => {
    expect(panelNavigation(`${origin}/embed/building/b1`, true, origin, prefix)).toBe('allow');
    expect(panelNavigation(`${origin}/embed/building/b1?perf=1`, true, origin, prefix)).toBe('allow');
    expect(panelNavigation(`${origin}/embed/building/b2`, true, origin, prefix)).toBe('block');
    expect(panelNavigation(`${origin}/embed/building/b1x`, true, origin, prefix)).toBe('block');
    expect(panelNavigation(`${origin}/embed/home/b1`, true, origin, prefix)).toBe('block');
    expect(panelNavigation(`${origin}/homes/h1`, true, origin, prefix)).toBe('block');
    expect(panelNavigation(`${origin}/vendor`, true, origin, prefix)).toBe('block');
    expect(panelNavigation(`${origin}/embed/building/b1/../b2`, true, origin, prefix)).toBe('block');
  });
  it('trust: messages only from the building page; sending only after it loaded', () => {
    const trust = createPanelTrust(origin, prefix);
    expect(trust.canSend()).toBe(false);
    trust.loaded(`${origin}/embed/building/b1?perf=1`);
    expect(trust.canSend()).toBe(true);
    expect(trust.acceptMessage(`${origin}/embed/building/b1?perf=1`)).toBe(true);
    expect(trust.acceptMessage(`${origin}/embed/building/b2`)).toBe(false);
  });
  it('nav inside the scope is a no-op; /homes/x and any other path close the panel (so a home must use buildingUnit/open)', async () => {
    const close = jest.fn();
    const actions = createPanelActions({ prefix, send: jest.fn(), refresh: jest.fn(), signOut: jest.fn(), reload: jest.fn(), close, openPassword: jest.fn() });
    await actions.nav('/embed/building/b1?perf=1');
    expect(close).not.toHaveBeenCalled();
    await actions.nav('/homes/h1');
    expect(close).toHaveBeenCalledTimes(1);
    await actions.nav('/');
    expect(close).toHaveBeenCalledTimes(2);
  });
});
