import { ApiError } from '@keyif/api-client';
import type { RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { AI_TEXT_MAX, AI_TEXT_MIN, aiDraftError, currentStructures, describeNotice, draftToForm, keepFittingAiOpenings, openingsAfterResize } from '../rooms/aiDraft';
import { applyWallLength } from '../rooms/configurator';
import type { AiRoomDraftResponse, DraftOpening } from '../rooms/rooms.api';
import webEn from '../../../web/src/i18n/locales/en.json';
import webTr from '../../../web/src/i18n/locales/tr.json';

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
beforeAll(async () => { await i18n.changeLanguage('en'); });

const door = { type: 'DOOR' as const, wallIndex: 0, offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' as const };
const column: RoomStructure = { id: 'c1', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 };
const rect = (openings: DraftOpening[] = [door], structures: RoomStructure[] = []): Pick<AiRoomDraftResponse, 'draft'> =>
  ({ draft: { kind: 'RECT', body: { name: 'Salon', ceilingHeight: 2.8, width: 4.235, depth: 5, openings, structures } } });

describe('draftToForm', () => {
  it('fills quick mode from a RECT draft with ai-open ids and the rectangle as structure base', () => {
    const form = draftToForm(rect([door, { ...door, type: 'WINDOW', wallIndex: 2, swing: 'NONE', sillHeight: 0.9 }], [column]), 'tr');
    expect(form).toMatchObject({ mode: 'quick', name: 'Salon', ceilingText: '2,80', widthText: '4,24', depthText: '5,00' });
    expect(form.openings.map((o) => o.id)).toEqual(['ai-open-1-1', 'ai-open-1-2']);
    expect(draftToForm(rect(), 'tr', 7).openings[0]!.id).toBe('ai-open-7-1');
    expect(form.structures).toEqual({ items: [column], mode: 'quick', polygon: [[0, 0], [4.235, 0], [4.235, 5], [0, 5]] });
    expect(form.points).toBeUndefined();
  });

  it('fills freeform from a POLYGON draft and keeps a counter-clockwise polygon as is', () => {
    const polygon: Vec2[] = [[0, 0], [9.73, 0], [9.73, 5.7], [0, 5.7]];
    const form = draftToForm({ draft: { kind: 'POLYGON', body: { name: 'Ev', ceilingHeight: 2.7, floorPolygon: polygon, openings: [{ ...door, type: 'OPENING', swing: 'NONE', sillHeight: 1.2 }] } } }, 'en');
    expect(form).toMatchObject({ mode: 'freeform', ceilingText: '2.70', points: polygon });
    expect(form.openings[0]).toMatchObject({ id: 'ai-open-1-1', type: 'OPENING', wallIndex: 0, sillHeight: 1.2 });
    expect(form.structures).toEqual({ items: [], mode: 'freeform', polygon });
  });

  it('reverses a clockwise polygon and moves openings to the same physical wall', () => {
    const clockwise: Vec2[] = [[0, 0], [0, 3], [4, 3], [4, 0]];
    // Wall 1 runs (0,3)→(4,3); 0.5 m from its start, 0.9 m wide, left hinge.
    const form = draftToForm({ draft: { kind: 'POLYGON', body: { name: 'R', ceilingHeight: 2.7, floorPolygon: clockwise, openings: [{ ...door, wallIndex: 1 }] } } }, 'en');
    expect(form.points).toEqual([[4, 0], [4, 3], [0, 3], [0, 0]]);
    // Reversed wall 1 → wall 4-2-1 = 1, which now runs (4,3)→(0,3): offset from the other end, hinge mirrored.
    expect(form.openings[0]).toMatchObject({ wallIndex: 1, offset: 2.6, swing: 'INWARD_RIGHT' });
  });
});

describe('aiDraftError', () => {
  it('names the length bounds for VALIDATION_FAILED and does not offer a retry', () => {
    const view = aiDraftError(t, new ApiError(400, 'VALIDATION_FAILED', 'text must be shorter than or equal to 2000 characters'));
    expect(view.text).toBe(`The description must be ${AI_TEXT_MIN}–${AI_TEXT_MAX} characters.`);
    expect(view.retryable).toBe(false);
    expect(view.text).not.toContain('shorter than');
  });

  it('lists ROOM_DRAFT_INVALID reasons once each and skips unknown reason codes', () => {
    const view = aiDraftError(t, new ApiError(422, 'ROOM_DRAFT_INVALID', 'invalid', [{ code: 'RECT_DIMS' }, { code: 'RECT_DIMS' }, { code: 'NOPE' }, { code: 'WALL_REF' }, 'junk']));
    expect(view.text).toBe(en.rooms.ai.errors.ROOM_DRAFT_INVALID);
    expect(view.reasons).toEqual([en.rooms.ai.invalid.RECT_DIMS, en.rooms.ai.invalid.WALL_REF]);
    expect(view.retryable).toBe(false);
  });

  it.each([
    ['AI_BUSY', 429, true], ['AI_TIMEOUT', 504, true], ['RATE_LIMITED', 429, true], ['NETWORK_ERROR', 0, true],
    ['AI_DRAFT_LIMIT', 429, false], ['FEATURE_NOT_IN_PLAN', 403, false], ['AI_REFUSAL', 422, false],
  ])('%s is retryable: %s', (code, status, retryable) => {
    const view = aiDraftError(t, new ApiError(status, code, 'server english'));
    expect(view.retryable).toBe(retryable);
    expect(view.text).toBe((en.rooms.ai.errors as Record<string, string>)[code]);
  });

  it('falls back to the generic text for unknown codes and non-API errors, never the server message', () => {
    expect(aiDraftError(t, new ApiError(500, 'SOMETHING_NEW', 'Internal detail'))).toEqual({ text: en.rooms.ai.errors.generic, retryable: false, reasons: [] });
    expect(aiDraftError(t, new ApiError(504, 'HTTP_504', 'Gateway'))).toMatchObject({ text: en.rooms.ai.errors.generic, retryable: true });
    expect(aiDraftError(t, new Error('boom'))).toEqual({ text: en.rooms.ai.errors.generic, retryable: true, reasons: [] });
  });
});

describe('describeNotice', () => {
  it('uses the configurator opening and wall names', () => {
    expect(describeNotice(t, 'en', 'assumptions', { code: 'OPENING_CENTRED', params: { type: 'OPENING' } })).toBe('The Opening was centred on its wall.');
    expect(describeNotice(t, 'en', 'assumptions', { code: 'OPENING_CENTRED', params: { type: 'DOOR' } })).toBe('The Door was centred on its wall.');
    expect(describeNotice(t, 'en', 'assumptions', { code: 'OPENING_DISTRIBUTED', params: { wall: 2, count: 3 } })).toContain('Wall 3');
    expect(describeNotice(t, 'en', 'warnings', { code: 'NEVER_SEEN' })).toBe('');
  });
});

describe('structures', () => {
  const square: Vec2[] = [[0, 0], [4, 0], [4, 4], [0, 4]];
  const base = { items: [column, { ...column, id: 'c2', x: 3.5, z: 3.5 }], mode: 'freeform' as const, polygon: square };

  it('keeps structures on the untouched polygon and hides them in the other mode or an open room', () => {
    expect(currentStructures(base, 'freeform', square, [])).toEqual({ items: base.items, dropped: 0, hidden: 0 });
    expect(currentStructures(base, 'quick', square, [])).toEqual({ items: [], dropped: 0, hidden: 2 });
    expect(currentStructures(base, 'freeform', null, [])).toEqual({ items: [], dropped: 0, hidden: 2 });
    expect(currentStructures(null, 'freeform', square, [])).toEqual({ items: [], dropped: 0, hidden: 0 });
  });

  it('applies quick structures in freeform only while the freeform plan was carried over from quick (AI-13d)', () => {
    const quick = { ...base, mode: 'quick' as const };
    expect(currentStructures(quick, 'freeform', square, [])).toEqual({ items: [], dropped: 0, hidden: 2 });
    expect(currentStructures(quick, 'freeform', square, [], true)).toEqual({ items: base.items, dropped: 0, hidden: 0 });
    expect(currentStructures(quick, 'freeform', null, [], true)).toEqual({ items: [], dropped: 0, hidden: 2 });
    // The flag never lets a freeform draft's structures into quick mode or onto a carried rectangle.
    expect(currentStructures(base, 'quick', square, [], true)).toEqual({ items: [], dropped: 0, hidden: 2 });
    expect(currentStructures(base, 'freeform', square, [], true)).toEqual({ items: [], dropped: 0, hidden: 2 });
  });

  it('drops a structure that no longer fits after the room shrinks', () => {
    const smaller: Vec2[] = [[0, 0], [2, 0], [2, 4], [0, 4]];
    const result = currentStructures(base, 'freeform', smaller, []);
    expect(result.dropped + result.items.length).toBe(2);
    expect(result.dropped).toBeGreaterThan(0);
  });
});

describe('edge resize keeps fitting AI openings only while the polygon stays counter-clockwise', () => {
  const square: Vec2[] = [[0, 0], [4, 0], [4, 4], [0, 4]];
  const opening = (id: string, wallIndex: number, offset: number): RoomOpening => ({ ...door, id, wallIndex, offset });

  it('keeps fitting AI openings and clears manual ones', () => {
    const openings = [opening('ai-open-1-1', 0, 0.5), opening('ai-open-1-2', 0, 2.8), opening('opening-1', 2, 0.5)];
    const next = applyWallLength(square, 0, 3);
    expect(openingsAfterResize(openings, next).map((o) => o.id)).toEqual(['ai-open-1-1']);
    expect(keepFittingAiOpenings(openings, [{ index: 0, length: 4 }])).toHaveLength(2);
  });

  it('clears everything when the resize flips the polygon (wall numbers change)', () => {
    const clockwise: Vec2[] = [[0, 0], [0, 4], [4, 4], [4, 0]];
    expect(openingsAfterResize([opening('ai-open-1-1', 1, 0)], clockwise)).toEqual([]);
  });
});

describe('rooms.ai strings', () => {
  const keys = (value: unknown, prefix = ''): string[] => value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, nested]) => keys(nested, `${prefix}.${key}`)) : [prefix];
  it('has the same keys in tr and en, copied from the web with NETWORK_ERROR, generic and elapsed added', () => {
    expect(keys(tr.rooms.ai).sort()).toEqual(keys(en.rooms.ai).sort());
    expect(keys(tr.rooms.ai).sort()).toEqual([...keys(webTr.rooms.ai), '.errors.NETWORK_ERROR', '.errors.generic', '.elapsed'].sort());
    expect(tr.rooms.ai.working).toBe('Hazırlanıyor…');
    expect(tr.rooms.ai.assumptions).toEqual(webTr.rooms.ai.assumptions);
    expect(en.rooms.ai.errors.AI_BUSY).toBe(webEn.rooms.ai.errors.AI_BUSY);
  });
});
