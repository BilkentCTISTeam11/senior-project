import { describe, expect, it } from 'vitest';
import * as web from './protocol';
import webSource from './protocol.ts?raw';
import { PENDING_KEY } from '../editor/pendingPlacements';

/**
 * M9-1f part 2: the `placePending` / `placePendingAck` schemas of the web and the mobile protocol copy must be identical (the app never
 * imports web code). The mobile copy is read by relative path with import.meta.glob (module and raw text). When the P3 branch brings its
 * own `protocolParity.test.ts`, add these samples to its lists as well.
 */
const mobileModules = import.meta.glob('../../../mobile/src/editor/protocol.ts', { eager: true }) as Record<string, ProtocolModule>;
const mobileSources = import.meta.glob('../../../mobile/src/editor/protocol.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const mobilePendingSources = import.meta.glob('../../../mobile/src/editor/pendingPlacements.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const mobile = Object.values(mobileModules)[0]!;
const mobilePendingSource = Object.values(mobilePendingSources)[0]!;
const mobileSource = Object.values(mobileSources)[0]!;
interface ProtocolModule { parseHostToWeb: (raw: unknown) => unknown; parseWebToHost: (raw: unknown) => unknown }

const id = '0192f0a1-7c3e-7000-8000-000000000001';
const pending = { type: 'placePending', designId: 'd-1', handoffId: 'h-1', productIds: [id], source: 'capture' };
const ack = { type: 'placePendingAck', handoffId: 'h-1' };
const samples: unknown[] = [
  pending, JSON.stringify(pending), { ...pending, source: 'home' }, { ...pending, source: 'b1' }, { ...pending, source: 'x' }, { ...pending, source: undefined },
  { ...pending, productIds: [] }, { ...pending, productIds: Array.from({ length: 8 }, () => id) }, { ...pending, productIds: Array.from({ length: 9 }, () => id) },
  { ...pending, productIds: ['nope'] },
  { ...pending, items: [{ productId: id, key: `s-${id}` }] }, { ...pending, items: [{ productId: id }] }, { ...pending, items: [{ productId: id.toUpperCase(), key: `s-${id}` }] },
  { ...pending, items: [{ productId: '0192f0a1-7c3e-7000-8000-000000000002' }] }, { ...pending, items: [] }, { ...pending, items: Array.from({ length: 9 }, () => ({ productId: id })) },
  { ...pending, items: Array.from({ length: 8 }, () => ({ productId: id })) }, { ...pending, items: [{ productId: id, key: 's-short' }] }, { ...pending, items: [{ productId: id, key: id }] },
  { ...pending, items: [{ productId: id, key: `s-${'-'.repeat(36)}` }] }, { ...pending, items: [{ productId: id, key: `s-${id.toUpperCase()}` }] },
  { ...pending, items: [{ productId: id, key: `s-${id}`, extra: 1 }] }, { ...pending, items: 'x' }, { ...pending, items: [{ key: `s-${id}` }] }, { ...pending, productIds: [id.toUpperCase()] }, { ...pending, handoffId: '' }, { ...pending, handoffId: 'x'.repeat(64) },
  { ...pending, handoffId: 'x'.repeat(65) }, { ...pending, designId: '' }, { ...pending, designId: 'x'.repeat(65) }, { ...pending, designId: undefined }, { type: 'placePending' }, JSON.stringify({ ...pending, pad: 'x'.repeat(33 * 1024) }), ack, JSON.stringify(ack), { ...ack, handoffId: '' }, { ...ack, handoffId: 'x'.repeat(65) }, { type: 'placePendingAck' },
];

describe('embed protocol: placePending in the web and mobile copies', () => {
  it('finds the mobile copy with the hand-off', () => {
    expect(mobile).toBeDefined();
    expect(mobileSource).toContain('placePending');
  });
  it('accept and reject the same hand-off and ack messages in both directions', () => {
    const normalise = (r: unknown) => (r === null ? null : (JSON.parse(JSON.stringify(r)) as unknown));
    for (const sample of samples) {
      expect(normalise(mobile.parseHostToWeb(sample)), `host ${JSON.stringify(sample)?.slice(0, 60)}`).toEqual(normalise(web.parseHostToWeb(sample)));
      expect(normalise(mobile.parseWebToHost(sample)), `web ${JSON.stringify(sample)?.slice(0, 60)}`).toEqual(normalise(web.parseWebToHost(sample)));
    }
    expect(web.parseHostToWeb(pending)).not.toBeNull();
    expect(web.parseHostToWeb({ ...pending, productIds: [] })).toBeNull();
    expect(web.parseWebToHost(ack)).not.toBeNull();
  });
  it('accepts per-item chips with a key and refuses items outside productIds or with a malformed key (the whole message is then ignored)', () => {
    const keyed = { ...pending, items: [{ productId: id, key: `s-${id}` }, { productId: id, key: 's-0192f0a1-7c3e-7000-8000-000000000009' }] };
    expect(web.parseHostToWeb(keyed)).toMatchObject({ type: 'placePending', items: keyed.items });
    expect(mobile.parseHostToWeb(keyed)).not.toBeNull();
    for (const bad of [{ ...pending, items: [{ productId: '0192f0a1-7c3e-7000-8000-000000000002' }] }, { ...pending, items: [{ productId: id, key: 's-short' }] }, { ...pending, items: [] }]) {
      expect(web.parseHostToWeb(bad)).toBeNull();
      expect(mobile.parseHostToWeb(bad)).toBeNull();
    }
    // The message stays far under the raw cap with 8 keyed items.
    expect(JSON.stringify({ ...pending, items: Array.from({ length: 8 }, () => ({ productId: id, key: `s-${id}` })) }).length).toBeLessThan(web.MAX_HOST_MESSAGE_CHARS);
  });
  it('use one strict s-<uuid> key shape: both protocol copies, the web tray (PENDING_KEY) and the phone (PENDING_KEY) carry the same regex', () => {
    const phone = /export const PENDING_KEY = \/(.+)\/;/.exec(mobilePendingSource)?.[1];
    expect(phone).toBeDefined();
    expect(phone).toBe(PENDING_KEY.source.replace(/\\\//g, '/'));
    for (const source of [webSource, mobileSource]) expect(source).toContain(`regex(/${phone}/).optional()`);
    expect(PENDING_KEY.test(`s-${id}`)).toBe(true);
    expect(PENDING_KEY.test(`s-${'-'.repeat(36)}`)).toBe(false);
    expect(PENDING_KEY.test(`s-${id.toUpperCase()}`)).toBe(false);
  });
  it('use the same raw host message cap', () => {
    const limit = (src: string) => /MAX_HOST_MESSAGE_CHARS = ([^;]+);/.exec(src)?.[1];
    expect(limit(mobileSource)).toBe(limit(webSource));
    expect(web.MAX_HOST_MESSAGE_CHARS).toBe(32 * 1024);
  });
  it('declare identical placePending and placePendingAck schema blocks', () => {
    const blocks = (source: string) => [...source.matchAll(/z\.object\(\{\s*(?:\/\/[^\n]*\n\s*)*type: z\.literal\('placePending(?:Ack)?'\)[\s\S]*?\}\)(?:\.refine\([^\n]*\))?,/g)]
      .map((m) => m[0].replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' '));
    expect(blocks(webSource)).toHaveLength(2);
    expect(blocks(mobileSource)).toEqual(blocks(webSource));
  });
  it('OC-37: both copies read the model preview message the same way', () => {
    for (const parse of [web.parseWebToHost, mobile.parseWebToHost]) {
      expect(parse({ type: 'photoModelPreview', state: 'shown' })).toEqual({ type: 'photoModelPreview', state: 'shown' });
      expect(parse({ type: 'photoModelPreview', state: 'failed' })).toEqual({ type: 'photoModelPreview', state: 'failed' });
      expect(parse({ type: 'photoModelPreview', state: 'other' })).toBeNull();
      expect(parse({ type: 'photoModelPreview' })).toBeNull();
    }
  });
});
