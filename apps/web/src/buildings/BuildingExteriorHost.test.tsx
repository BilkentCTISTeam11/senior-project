// @vitest-environment jsdom
import { act, useEffect, type ReactNode } from 'react';
import { syntheticBuildingRooms } from '@keyif/scene-engine';
import type { BuildingExterior } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiErrorBody } from '../api/client';
import type * as Client from '../api/client';
import { BuildingExteriorHost } from './BuildingExteriorHost';
import type { BuildingExteriorScene } from './buildingExteriorModel';
import { useBuilding } from './buildings.api';
import { byLabel, click, flush, mount, type } from './testkit';

/**
 * P3-8e S5: the host and the "Dış görünüm" card of the building page against a mocked API: the defaults, the one-tap bulk door answer, marking the entrance,
 * the save (the whole object in ONE PATCH, `baseUpdatedAt`), a 409 BUILDING_CHANGED, and the capability gate (no key, no card, no facade request).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = '2026-11-01T00:00:00.000Z';
const later = '2026-11-02T00:00:00.000Z';
const srv = vi.hoisted(() => ({
  calls: [] as { method: string; path: string; body?: unknown }[],
  exterior: undefined as unknown,
  updatedAt: '2026-11-01T00:00:00.000Z',
  facade: undefined as unknown,
  patchError: null as null | ApiErrorBody,
  capabilities: ['building-exterior@1'] as string[],
}));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return {
    ...actual,
    api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
      const method = options.method ?? 'GET';
      srv.calls.push({ method, path, body: options.body });
      if (path === '/buildings/b1' && method === 'GET') {
        const building = { id: 'b1', name: 'Güneş Apt', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: srv.updatedAt, ...(srv.exterior === undefined ? {} : { exterior: srv.exterior }) };
        return structuredClone({ building, levels: [{ id: 'L0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 }, { id: 'L1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 }, { id: 'L2', name: '2. Kat', kind: 'NORMAL', sortOrder: 2, elevation: 6 }], units: [], schedule: {} });
      }
      if (path === '/buildings/b1' && method === 'PATCH') {
        if (srv.patchError) throw new actual.ApiError(srv.patchError);
        srv.exterior = (options.body as { exterior: unknown }).exterior;
        srv.updatedAt = later;
        return { id: 'b1' };
      }
      if (path === '/buildings/b1/facade') return structuredClone(srv.facade);
      return undefined;
    },
  };
});

/** The scene the host handed the view last (written from an effect, read by the tests). */
const seen: { scene: BuildingExteriorScene | undefined } = { scene: undefined };
function Probe({ scene }: { scene: BuildingExteriorScene | undefined }): ReactNode {
  useEffect(() => { seen.scene = scene; });
  return <p data-testid="view">{scene ? 'with-exterior' : 'plain'}</p>;
}
function Page(): ReactNode {
  const q = useBuilding('b1');
  if (!q.data) return null;
  return (
    <BuildingExteriorHost id="b1" detail={q.data} visible>
      {(s) => <Probe scene={s} />}
    </BuildingExteriorHost>
  );
}
const routes = [{ path: '/buildings/:id', Component: Page }];
const open = async () => {
  const m = await mount(routes, '/buildings/b1', 'tr');
  for (let i = 0; i < 8; i++) await flush();
  return m;
};

beforeEach(() => {
  srv.calls.length = 0;
  srv.exterior = null;
  srv.updatedAt = at;
  srv.patchError = null;
  srv.capabilities = ['building-exterior@1'];
  srv.facade = syntheticBuildingRooms({ levels: 3, unitsPerLevel: 2, roomsPerUnit: 2, seed: 1 });
  seen.scene = undefined;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ capabilities: srv.capabilities }), { status: 200 })));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const card = (el: Element) => el.querySelector('[data-testid="building-exterior-card"]');
const testid = (el: Element, id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const patches = () => srv.calls.filter((c) => c.method === 'PATCH');
const radio = (el: Element, text: string) => [...el.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === text) ?? null;

describe('capability gating', () => {
  it('the capability is there: the card shows, the view gets a scene and the facade is read once', async () => {
    const { element, done } = await open();
    expect(card(element)).not.toBeNull();
    expect(testid(element, 'view')!.textContent).toBe('with-exterior');
    expect(seen.scene!.model).not.toBeNull();
    expect(srv.calls.filter((c) => c.path === '/buildings/b1/facade')).toHaveLength(1);
    done();
  });

  it('no capability key: no card, no scene, no facade request', async () => {
    srv.capabilities = ['building-massing@1'];
    const { element, done } = await open();
    expect(card(element)).toBeNull();
    expect(testid(element, 'view')!.textContent).toBe('plain');
    expect(srv.calls.some((c) => c.path.endsWith('/facade'))).toBe(false);
    done();
  });

  it('an API without the exterior key (an old API): no card, no scene, no facade request', async () => {
    srv.exterior = undefined;
    const { element, done } = await open();
    expect(card(element)).toBeNull();
    expect(testid(element, 'view')!.textContent).toBe('plain');
    expect(srv.calls.some((c) => c.path.endsWith('/facade'))).toBe(false);
    done();
  });
});

describe('the card', () => {
  it('shows the defaults: Kırma chosen, nothing typed, no entrance, doors waiting, save disabled', async () => {
    const { element, done } = await open();
    expect(radio(element, 'Kırma')!.getAttribute('aria-checked')).toBe('true');
    expect(radio(element, 'Beşik')!.getAttribute('aria-checked')).toBe('false');
    expect(byLabel(element, 'Çatı eğimi (°)')!.value).toBe('');
    expect(byLabel(element, 'Dış duvar kalınlığı (m)')!.value).toBe('');
    expect(testid(element, 'building-exterior-entrance-state')!.textContent).toContain('işaretlenmedi');
    expect(testid(element, 'building-exterior-doors-count')!.textContent).toMatch(/^\d+ kapı yanıt bekliyor/);
    expect(testid(element, 'building-exterior-save')!.hasAttribute('disabled')).toBe(true);
    expect(testid(element, 'building-exterior-approx')).toBeNull(); // the label of the 3D view is the view's own
    expect(element.textContent).toContain('rölöve, cephe çizimi veya ruhsat çizimi değildir');
    done();
  });

  it('"Hepsini balkon korkuluğu yap" answers every door in one tap and saves doorsDefault BALCONY (no per-door answers)', async () => {
    const { element, done } = await open();
    const count = Number(/^(\d+)/.exec(testid(element, 'building-exterior-doors-count')!.textContent!)![1]);
    expect(count).toBeGreaterThan(0);
    await click(testid(element, 'building-exterior-bulk'));
    expect(testid(element, 'building-exterior-bulk')).toBeNull();
    expect(testid(element, 'building-exterior-bulk-on')).not.toBeNull();
    expect(testid(element, 'building-exterior-doors-count')!.textContent).toBe('Yanıt bekleyen kapı yok.');
    // Every row shows Balkon as chosen, and the scene's envelope has no undecided door left.
    const balconyRows = [...element.querySelectorAll('[data-testid^="building-door-"] [role="radio"][aria-checked="true"]')];
    expect(balconyRows).toHaveLength(count);
    expect(seen.scene!.model!.result.undecidedDoors).toHaveLength(0);
    await click(testid(element, 'building-exterior-save'));
    expect(patches()).toHaveLength(1);
    const body = patches()[0]!.body as { baseUpdatedAt: string; exterior: BuildingExterior };
    expect(body.baseUpdatedAt).toBe(at);
    expect(body.exterior.doorsDefault).toBe('BALCONY');
    expect(body.exterior.doors).toBeUndefined();
    done();
  });

  it('a per-door answer beats the bulk answer and is saved under its opening id', async () => {
    const { element, done } = await open();
    await click(testid(element, 'building-exterior-bulk'));
    const row = element.querySelector<HTMLElement>('[data-testid^="building-door-"]')!;
    const openingId = row.dataset.testid!.replace('building-door-', '');
    await click([...row.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === 'Dış kapı')!);
    await click(testid(element, 'building-exterior-save'));
    const body = patches()[0]!.body as { exterior: BuildingExterior };
    expect(body.exterior.doors).toEqual({ [openingId]: 'EXTERIOR_DOOR' });
    expect(body.exterior.doorsDefault).toBe('BALCONY');
    done();
  });

  it('marking the entrance: the button turns the 3D view into marking mode, a click point becomes the entrance, which saves and can be cleared', async () => {
    const { element, done } = await open();
    expect(seen.scene!.marking).toBe(false);
    await click(testid(element, 'building-exterior-mark'));
    expect(seen.scene!.marking).toBe(true);
    const env = seen.scene!.model!.result.envelope!;
    const seg = env.segments.find((s) => s.levelId === env.levels[0]!.levelId)!;
    const point = { x: (seg.a[0] + seg.b[0]) / 2, z: (seg.a[1] + seg.b[1]) / 2 };
    await act(async () => { seen.scene!.onMark(point); });
    await flush();
    expect(seen.scene!.marking).toBe(false);
    expect(seen.scene!.model!.entrance).not.toBeNull();
    expect(testid(element, 'building-exterior-entrance-state')!.textContent).toContain('Giriş işaretlendi');
    await click(testid(element, 'building-exterior-save'));
    const exterior = (patches()[0]!.body as { exterior: BuildingExterior }).exterior;
    expect(exterior.entrance!.x).toBeCloseTo(point.x, 3);
    expect(exterior.entrance!.z).toBeCloseTo(point.z, 3);
    // Cleared again: the entrance is dropped from the draft.
    await click(testid(element, 'building-exterior-entrance-clear'));
    expect(seen.scene!.model!.entrance).toBeNull();
    expect(testid(element, 'building-exterior-entrance-state')!.textContent).toContain('işaretlenmedi');
    done();
  });

  it('typing a pitch and picking a roof type saves the whole object in ONE PATCH, keeps the WINGS scope, and the success is shown', async () => {
    const { element, done } = await open();
    await click(radio(element, 'Beşik'));
    await type(byLabel(element, 'Çatı eğimi (°)'), '35');
    await flush();
    expect(testid(element, 'building-exterior-save')!.hasAttribute('disabled')).toBe(false);
    await click(testid(element, 'building-exterior-save'));
    expect(patches()).toHaveLength(1);
    const body = patches()[0]!.body as { baseUpdatedAt: string; exterior: BuildingExterior };
    expect(body.exterior.roof).toMatchObject({ type: 'GABLE', pitchDeg: 35, scope: 'WINGS' });
    expect(body.exterior.v).toBe(1);
    expect(testid(element, 'building-exterior-saved')).not.toBeNull();
    // The refetch brought the saved object: nothing is dirty and Gable is the stored choice.
    expect(testid(element, 'building-exterior-save')!.hasAttribute('disabled')).toBe(true);
    expect(radio(element, 'Beşik')!.getAttribute('aria-checked')).toBe('true');
    done();
  });

  it('a number outside the schema range is refused in the field and cannot be saved', async () => {
    const { element, done } = await open();
    await type(byLabel(element, 'Dış duvar kalınlığı (m)'), '3');
    await flush();
    expect(element.textContent).toContain('0,05 ile 1 arasında bir sayı yaz.');
    expect(testid(element, 'building-exterior-save')!.hasAttribute('disabled')).toBe(true);
    expect(patches()).toHaveLength(0);
    done();
  });

  it('a 409 BUILDING_CHANGED reloads, says so, and keeps the draft; the next Save goes out on the reloaded version', async () => {
    const { element, done } = await open();
    await click(radio(element, 'Düz'));
    srv.patchError = { statusCode: 409, code: 'BUILDING_CHANGED', message: 'changed' } as ApiErrorBody;
    srv.updatedAt = later; // somebody else saved meanwhile
    await click(testid(element, 'building-exterior-save'));
    expect(patches()).toHaveLength(1);
    expect(element.textContent).toContain('Bina başka bir yerde değişti ve yeniden yüklendi');
    expect(radio(element, 'Düz')!.getAttribute('aria-checked')).toBe('true'); // the draft stays
    expect(testid(element, 'building-exterior-saved')).toBeNull();
    srv.patchError = null;
    await click(testid(element, 'building-exterior-save'));
    expect(patches()).toHaveLength(2);
    expect((patches()[1]!.body as { baseUpdatedAt: string }).baseUpdatedAt).toBe(later);
    expect(testid(element, 'building-exterior-saved')).not.toBeNull();
    done();
  });

  it('an EXTERIOR_INVALID answer names the field and keeps the draft', async () => {
    const { element, done } = await open();
    await click(radio(element, 'Düz'));
    srv.patchError = { statusCode: 400, code: 'EXTERIOR_INVALID', message: 'bad', details: { path: 'roof.type', reason: 'invalid_value' } } as ApiErrorBody;
    await click(testid(element, 'building-exterior-save'));
    expect(element.textContent).toContain('Kaydedilemedi: Çatı tipi geçersiz.');
    expect(radio(element, 'Düz')!.getAttribute('aria-checked')).toBe('true');
    done();
  });
});
