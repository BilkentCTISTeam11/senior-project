import {
  BUILT_ACTIONS,
  createWebViewTrust,
  editorUrl,
  isNewRoomFlag,
  newRoomEditorSearch,
  hostMessageScript,
  injectedBootstrap,
  isAllowedWebOrigin,
  isValidDesignId,
  mapWebPathToRoute,
  originOf,
  parseHostToWeb,
  parseWebToHost,
  webViewNavigation,
} from '../editor/bridge';

describe('mapWebPathToRoute', () => {
  it('closes the editor for /rooms and anything unknown', () => {
    expect(mapWebPathToRoute('/rooms')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute('/rooms/')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute('/')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute('/admin')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute('/login?returnTo=/editor/x')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute('/p/')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute('/p/a/b')).toEqual({ kind: 'close' });
    expect(mapWebPathToRoute('/messages/new')).toEqual({ kind: 'route', href: '/messages/new?design=', action: 'messageVendor' });
    expect(mapWebPathToRoute('/messages/new?design=%3Cscript%3E')).toEqual({ kind: 'route', href: '/messages/new?design=', action: 'messageVendor' });
  });

  it('maps the editor exits to app routes', () => {
    expect(mapWebPathToRoute('/plans')).toEqual({ kind: 'route', href: '/plans', action: 'plans' });
    expect(mapWebPathToRoute('/p/ince-ahsap-sandalye')).toEqual({
      kind: 'route', href: '/product/ince-ahsap-sandalye', action: 'product', param: 'ince-ahsap-sandalye',
    });
    expect(mapWebPathToRoute('/v/demir-mobilya')).toEqual({
      kind: 'route', href: '/vendor/demir-mobilya', action: 'vendor', param: 'demir-mobilya',
    });
    expect(mapWebPathToRoute('/messages/new?design=0192a-bc')).toEqual({ kind: 'route', href: '/messages/new?design=', action: 'messageVendor' });
  });

  it('opens the implemented plans screen and preserves quota reasons', () => {
    expect(BUILT_ACTIONS.has('plans')).toBe(true);
    expect(mapWebPathToRoute('/plans', { reason: 'quota' })).toEqual({ kind: 'route', href: '/plans?reason=quota', action: 'plans' });
    expect(mapWebPathToRoute('/plans?reason=quota')).toEqual({ kind: 'route', href: '/plans?reason=quota', action: 'plans' });
  });
});

describe('message validation', () => {
  it('parses valid page messages and rejects invalid ones', () => {
    expect(parseWebToHost('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'space-1' })).toEqual({ type: 'homeRoom/selected', spaceId: 'space-1' });
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'space-1', action: 'design' })).toEqual({ type: 'homeRoom/selected', spaceId: 'space-1', action: 'design' });
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'space-1', action: 'menu' })).toEqual({ type: 'homeRoom/selected', spaceId: 'space-1', action: 'menu' });
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'space-1', action: 'open' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'space-1', action: 1 })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: '' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'x'.repeat(65) })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/other', spaceId: 'a' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/cleared' })).toEqual({ type: 'homeRoom/cleared' });
    expect(parseWebToHost('{"type":"homeRoom/cleared"}')).toEqual({ type: 'homeRoom/cleared' });
    expect(parseWebToHost({ type: 'homeRoom/deselect' })).toBeNull(); // host -> web only
    // P3-8a R3-8: "Evi aç" of the read-only building view
    expect(parseWebToHost({ type: 'buildingUnit/open', homeId: 'h_1-A' })).toEqual({ type: 'buildingUnit/open', homeId: 'h_1-A' });
    expect(parseWebToHost('{"type":"buildingUnit/open","homeId":"3f6c1c52-8a41-4d38-9b64-0d9f5a7b2c10"}')).toEqual({ type: 'buildingUnit/open', homeId: '3f6c1c52-8a41-4d38-9b64-0d9f5a7b2c10' });
    for (const homeId of [undefined, '', 'x'.repeat(65), 'a/b', '../x', 'a b', 'a?b', 5, null]) expect(parseWebToHost({ type: 'buildingUnit/open', homeId })).toBeNull();
    expect(parseWebToHost({ type: 'buildingUnit/open' })).toBeNull();
    expect(parseWebToHost({ type: 'buildingUnit/opened', homeId: 'h1' })).toBeNull();
    expect(parseWebToHost({ type: 'nav', path: '/plans', state: { reason: 'quota' } }))
      .toEqual({ type: 'nav', path: '/plans', state: { reason: 'quota' } });
    expect(parseWebToHost({ type: 'editor/state', dirty: true, saving: false, version: 2 }))
      .toEqual({ type: 'editor/state', dirty: true, saving: false, version: 2 });
    expect(parseWebToHost({ type: 'perf', fps: { p50: 60, p10: 50, avg: 58 }, windowSec: 20, sample: 1 })).not.toBeNull();
    expect(parseWebToHost('{')).toBeNull();
    expect(parseWebToHost({ type: 'nav', path: 'https://evil.example' })).toBeNull();
    expect(parseWebToHost({ type: 'auth/refresh' })).toBeNull();
    expect(parseWebToHost({ type: 'unknown' })).toBeNull();
    expect(parseWebToHost(null)).toBeNull();
  });

  it('parses host messages', () => {
    expect(parseHostToWeb({ type: 'auth/token', accessToken: null })).toEqual({ type: 'auth/token', accessToken: null });
    expect(parseHostToWeb({ type: 'error', message: 'auth/refresh rate limit exceeded' }))
      .toEqual({ type: 'error', message: 'auth/refresh rate limit exceeded' });
    expect(parseHostToWeb({ type: 'locale', lng: 'fr' })).toBeNull();
    expect(parseHostToWeb({ type: 'homeRoom/deselect' })).toEqual({ type: 'homeRoom/deselect' });
    expect(parseHostToWeb('{"type":"homeRoom/deselect"}')).toEqual({ type: 'homeRoom/deselect' });
    expect(parseHostToWeb({ type: 'homeRoom/cleared' })).toBeNull(); // page -> host only
    expect(parseHostToWeb({ type: 'homeRoom/deselected' })).toBeNull();
    expect(parseHostToWeb({ type: 'buildingUnit/open', homeId: 'h1' })).toBeNull(); // page -> host only
  });
});

describe('helpers', () => {
  it('builds URLs and scripts', () => {
    expect(originOf('http://192.168.1.5:5173/editor/x?perf=1')).toBe('http://192.168.1.5:5173');
    expect(originOf('HTTPS://Example.com')).toBe('https://example.com');
    expect(originOf('keyif://x')).toBeNull();
    expect(editorUrl('http://h:5173/', 'abc', { perf: true })).toBe('http://h:5173/editor/abc?perf=1');
    expect(editorUrl('http://h:5173', 'abc', { perf: false, appWeb: true })).toBe('http://h:5173/editor/abc?perf=0&host=app-web');
    expect(isValidDesignId('0192f0a1-7c3e-7000-8000-000000000000')).toBe(true);
    expect(isValidDesignId('../x')).toBe(false);
    const bootstrap = injectedBootstrap({ accessToken: 't"k', locale: 'en' }, 'https://web.example');
    expect(bootstrap).toContain('if (location.origin === "https://web.example")');
    expect(bootstrap).toContain(JSON.stringify({ accessToken: 't"k', locale: 'en' }));
    expect(hostMessageScript({ type: 'host/back' }, 'https://web.example'))
      .toBe('if (location.origin === "https://web.example") { window.__keyifHostReceive && window.__keyifHostReceive({"type":"host/back"}); } true;');
  });

  it('keeps the native bridge on the editor origin', () => {
    const allowed = 'https://editor.example';
    expect(isAllowedWebOrigin('https://editor.example/editor/1', allowed)).toBe(true);
    expect(isAllowedWebOrigin('data:text/html,attacker', allowed)).toBe(false);
    expect(isAllowedWebOrigin('blob:https://editor.example/id', allowed)).toBe(false);
    expect(isAllowedWebOrigin('https://elsewhere.example/editor/1', allowed)).toBe(false);
    expect(isAllowedWebOrigin(null, allowed)).toBe(false);

    expect(webViewNavigation('https://editor.example/editor/1', true, allowed)).toBe('allow');
    expect(webViewNavigation('data:text/html,attacker', true, allowed)).toBe('block');
    expect(webViewNavigation('blob:https://editor.example/id', undefined, allowed)).toBe('block');
    expect(webViewNavigation('about:blank', true, allowed)).toBe('block');
    expect(webViewNavigation('data:text/html,child', false, allowed)).toBe('allow');
    expect(webViewNavigation('blob:https://editor.example/id', false, allowed)).toBe('allow');
    expect(webViewNavigation('https://elsewhere.example', true, allowed)).toBe('external');
    expect(webViewNavigation('https://elsewhere.example', false, allowed)).toBe('block');
    expect(webViewNavigation('keyif://malicious', true, allowed)).toBe('block');

    const trust = createWebViewTrust(allowed);
    expect(trust.canSend()).toBe(false);
    trust.loaded('https://editor.example/editor/1');
    expect(trust.canSend()).toBe(true);
    expect(trust.navigation('data:text/html,attacker', true)).toBe('block');
    expect(trust.canSend()).toBe(false);
    expect(trust.acceptMessage('data:text/html,attacker')).toBe(false);
    expect(trust.canSend()).toBe(false);
    expect(trust.acceptMessage('https://editor.example/editor/1')).toBe(true);
    expect(trust.canSend()).toBe(true);
    trust.loaded('blob:https://editor.example/id');
    expect(trust.canSend()).toBe(false);
  });
});

it('forwards only UUID placement parameters into the embedded editor', () => {
  const place = '0192f0a1-7c3e-7000-8000-000000000000';
  expect(editorUrl('http://h:5173', 'abc', { perf: false, place })).toBe(`http://h:5173/editor/abc?perf=0&place=${place}`);
  for (const invalid of ['abc', '../x', 'a&place=b', '', undefined]) {
    expect(editorUrl('http://h:5173', 'abc', { perf: false, place: invalid })).toBe('http://h:5173/editor/abc?perf=0');
  }
  expect(isValidDesignId('abc')).toBe(false);
});

it('routes the editor cost-sheet exit to a design inquiry with its id', () => {
  const id = '0192f0a1-7c3e-7000-8000-000000000000';
  expect(BUILT_ACTIONS.has('messageVendor')).toBe(true);
  expect(mapWebPathToRoute(`/messages/new?design=${id}`)).toEqual({ kind: 'route', href: `/messages/new?design=${id}`, action: 'messageVendor', param: id });
});

const focusId = '01234567-89ab-cdef-0123-456789abcdef';
it.each(['dimensions', 'openings', 'structures'])('editorUrl forwards validated %s and UUID focus', (panel) => {
  const url = new URL(editorUrl('https://example.com', focusId, { perf: false, panel, focus: focusId }));
  expect(url.searchParams.get('panel')).toBe(panel);
  expect(url.searchParams.get('focus')).toBe(focusId);
});
it('editorUrl drops unknown panels and non-UUID focus, including query injection', () => {
  const url = new URL(editorUrl('https://example.com', focusId, { perf: false, panel: 'openings&admin=1', focus: 'bad&admin=1' }));
  expect(url.searchParams.has('panel')).toBe(false);
  expect(url.searchParams.has('focus')).toBe(false);
  expect(url.searchParams.has('admin')).toBe(false);
});

it('CV2-16c2: editorUrl carries newRoom=1 (before place); creation screens open newRoomEditorSearch', () => {
  const place = '0192f0a1-7c3e-7000-8000-000000000000';
  expect(editorUrl('http://h:5173', 'abc', { perf: false, newRoom: true })).toBe('http://h:5173/editor/abc?perf=0&newRoom=1');
  expect(editorUrl('http://h:5173', 'abc', { perf: false, newRoom: true, place })).toBe(`http://h:5173/editor/abc?perf=0&newRoom=1&place=${place}`);
  expect(editorUrl('http://h:5173', 'abc', { perf: false, newRoom: false })).toBe('http://h:5173/editor/abc?perf=0');
  expect(newRoomEditorSearch(undefined)).toBe('?newRoom=1');
  expect(newRoomEditorSearch('bad&x=1')).toBe('?newRoom=1');
  expect(newRoomEditorSearch(place)).toBe(`?newRoom=1&place=${place}`);
  expect(isNewRoomFlag('1')).toBe(true);
  expect(isNewRoomFlag('0')).toBe(false);
  expect(isNewRoomFlag(undefined)).toBe(false);
});
