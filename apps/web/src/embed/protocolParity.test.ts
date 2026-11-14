import { describe, expect, it } from 'vitest';
import * as web from './protocol';
import webSource from './protocol.ts?raw';

/**
 * The web and the mobile copy of the embed protocol must stay in step (the app never imports web code). The mobile copy is
 * loaded by relative path with import.meta.glob (module and raw text), so the web typecheck does not need to include it.
 */
const mobileModules = import.meta.glob('../../../mobile/src/editor/protocol.ts', { eager: true }) as Record<string, ProtocolModule>;
const mobileSources = import.meta.glob('../../../mobile/src/editor/protocol.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const mobile = Object.values(mobileModules)[0]!;
const mobileSource = Object.values(mobileSources)[0]!;

type Parser = (raw: unknown) => unknown;
interface ProtocolModule { parseHostToWeb: Parser; parseWebToHost: Parser }

const view = { type: 'homeStair/view', levelId: 'l1', mode: 'only', focus: 'lower' };
const draft = { type: 'homeStair/draft', rev: 3, connectionId: null, params: { version: 2 }, spaceAId: 'a', spaceBId: 'b' };
const ack = { type: 'homeStair/draftApplied', rev: 2 };
const selected = { type: 'homeRoom/selected', spaceId: 's1' };
const selectedDesign = { ...selected, action: 'design' };
const camera = { type: 'homeStair/camera', azimuth: -2.356 };
const drag = { type: 'homeStair/drag', phase: 'move', point: [1.25, -3] };

const hostSamples: unknown[] = [
  view, JSON.stringify(view), { ...view, levelId: null, mode: 'upTo', focus: 'pair' }, { ...view, focus: 'upper' }, { ...view, levelId: 'x'.repeat(64) },
  { ...view, levelId: '' }, { ...view, levelId: 'x'.repeat(65) }, { ...view, levelId: 3 }, { ...view, levelId: undefined }, { ...view, mode: 'all' }, { ...view, focus: 'both' },
  { ...view, mode: undefined }, { ...view, focus: undefined }, { type: 'homeStair/view' }, { ...view, extra: 1 }, 'not json',
  draft, { ...draft, rev: -1 }, { ...draft, homeUpdatedAt: '2026-11-10T00:00:00.000Z' }, { ...draft, homeUpdatedAt: '' }, { ...draft, homeUpdatedAt: 'x'.repeat(64) }, { ...draft, homeUpdatedAt: 'x'.repeat(65) }, { ...draft, homeUpdatedAt: 5 }, { ...draft, homeUpdatedAt: null }, { ...draft, connectionId: '' }, { ...draft, spaceBId: 'x'.repeat(65) },
  { ...view, pad: 'x'.repeat(33 * 1024) }, JSON.stringify({ ...view, pad: 'x'.repeat(33 * 1024) }), ack, selected,
];
const webSamples: unknown[] = [ack, { ...ack, rev: -1 }, { type: 'homeStair/draftApplied' }, selected, { ...selected, spaceId: '' }, view, draft,
  // P3-3e: homeRoom/selected action (valid, missing = menu, invalid)
  selectedDesign, JSON.stringify(selectedDesign), { ...selected, action: 'menu' }, { ...selected, action: 'open' }, { ...selected, action: '' }, { ...selected, action: 3 }, { ...selected, action: null }, { ...selected, action: undefined }, { ...selectedDesign, spaceId: 'x'.repeat(65) }, { ...selectedDesign, extra: 1 },
  camera, JSON.stringify(camera), { ...camera, azimuth: 0 }, { ...camera, azimuth: -Math.PI }, { ...camera, azimuth: Number.NaN }, { ...camera, azimuth: Infinity },
  { ...camera, azimuth: '1' }, { type: 'homeStair/camera' }, { ...camera, extra: 1 },
  drag, JSON.stringify(drag), ...['start', 'end', 'cancel'].map((phase) => ({ ...drag, phase })), { ...drag, phase: 'drop' }, { ...drag, phase: undefined }, { ...drag, point: [1] }, { ...drag, point: [1, 2, 3] },
  { ...drag, point: ['1', 2] }, { ...drag, point: [Number.NaN, 2] }, { ...drag, point: [1, Infinity] }, { ...drag, point: undefined }, { ...drag, extra: 1 }, { type: 'homeStair/drag' },
  // P3-prep B: size and free-string limits of the page → host messages
  { type: 'nav', path: '/rooms' }, { type: 'nav', path: `/${'a'.repeat(2047)}` }, { type: 'nav', path: `/${'a'.repeat(2048)}` }, { type: 'nav', path: '/x', state: { pad: 'x'.repeat(33 * 1024) } }, JSON.stringify({ type: 'nav', path: '/x', state: { pad: 'x'.repeat(33 * 1024) } }), 'x'.repeat(33 * 1024),
  { type: 'error', message: 'e'.repeat(2000) }, { type: 'error', message: 'e'.repeat(2001) }, { type: 'auth/refresh', requestId: 'r'.repeat(128) }, { type: 'auth/refresh', requestId: 'r'.repeat(129) },
  { type: 'ready', pad: 'x'.repeat(33 * 1024) }, { type: 'ready' },
  // Vendor panel → app: start the 3D scan for this product
  { type: 'scan', productId: '0f8c3a52-1b2d-4c3e-9f00-a1b2c3d4e5f6' }, JSON.stringify({ type: 'scan', productId: '0F8C3A52-1B2D-4C3E-9F00-A1B2C3D4E5F6' }),
  { type: 'scan', productId: 'new' }, { type: 'scan', productId: '' }, { type: 'scan' }, { type: 'scan', productId: '0f8c3a52-1b2d-4c3e-9f00-a1b2c3d4e5f6', extra: 1 }];

/** The `homeStair/<name>` and `homeRoom/<name>` z.object blocks of a protocol source, comments and whitespace removed. */
function stairBlocks(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/z\.object\(\{\s*(?:\/\/[^\n]*\n\s*)*type: z\.literal\('home(?:Stair|Room)\/[A-Za-z]+'\)[\s\S]*?\}\)/g)) out.push(m[0].replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' '));
  return out;
}

describe('embed protocol: web and mobile copies', () => {
  it('finds the mobile copy', () => {
    expect(mobile, 'apps/mobile/src/editor/protocol.ts').toBeDefined();
    expect(mobileSource).toContain('homeStair/view');
  });

  it('accept and reject the same homeStair/* host and web messages', () => {
    const normalise = (r: unknown) => (r === null ? null : JSON.parse(JSON.stringify(r)) as unknown);
    for (const sample of hostSamples) expect(normalise(mobile.parseHostToWeb(sample)), `host ${JSON.stringify(sample)?.slice(0, 80)}`).toEqual(normalise(web.parseHostToWeb(sample)));
    for (const sample of webSamples) expect(normalise(mobile.parseWebToHost(sample)), `web ${JSON.stringify(sample)?.slice(0, 80)}`).toEqual(normalise(web.parseWebToHost(sample)));
    // the sample set really exercises both outcomes
    expect(web.parseHostToWeb(view)).not.toBeNull();
    expect(web.parseHostToWeb({ ...view, mode: 'all' })).toBeNull();
  });

  it('declare identical homeStair/* and homeRoom/* schema blocks', () => {
    const webBlocks = stairBlocks(webSource);
    const mobileBlocks = stairBlocks(mobileSource);
    expect(webBlocks.length).toBe(6); // stair view, draft, draftApplied, camera, drag + homeRoom/selected
    expect(webBlocks.some((block) => block.includes("homeRoom/selected") && block.includes("action: z.enum(['design', 'menu']).optional()"))).toBe(true);
    expect(mobileBlocks).toEqual(webBlocks);
  });

  it('use the same host message size limit', () => {
    const limit = (s: string) => /MAX_HOST_MESSAGE_CHARS = ([^;]+);/.exec(s)?.[1];
    expect(limit(mobileSource)).toBe(limit(webSource));
    expect(web.MAX_HOST_MESSAGE_CHARS).toBe(32 * 1024);
  });

  it('use the same page message size limit (web only adds the higher share/image limit)', () => {
    const limit = (s: string) => /MAX_WEB_MESSAGE_CHARS = ([^;]+);/.exec(s)?.[1];
    expect(limit(mobileSource)).toBe(limit(webSource));
    expect(web.MAX_WEB_MESSAGE_CHARS).toBe(32 * 1024);
    expect(mobileSource).not.toContain('share/image');
  });

  it('declare identical limits on the free string fields', () => {
    const limits = (s: string) => [/requestId: z\.string\(\)[^,}]*/, /path: z\.string\(\)[^,]*startsWith/, /message: z\.string\(\)\.max\(\d+\)/g].map((re) => [...s.matchAll(re.global ? re : new RegExp(re.source, 'g'))].map((m) => m[0]));
    expect(limits(mobileSource)).toEqual(limits(webSource));
    expect(limits(webSource)[0]).toEqual(['requestId: z.string().min(1).max(128) ']);
  });
});
