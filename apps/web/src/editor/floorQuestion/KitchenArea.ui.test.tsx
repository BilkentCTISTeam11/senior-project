// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { BUILTIN_FLOOR_KEY, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, FLOORQ_KITCHEN_ZONE_ID, floorAnswerMember, storedKitchenZone, wallsOf } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type CapturedObject, type MaterialRef, type SceneDocument } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { MatchBanner } from '../match/MatchBanner';
import { resetMatchQueueForTests, useMatchStore } from '../match/match.store';
import { product, proposalOf, scanRoom } from '../match/matchTestKit';
import { useFloorMemory } from './floorMemory';
import { useFloorQuestionUi } from './floorQuestion';
import { FloorQuestionPlanOutline } from './FloorQuestionPlanOutline';
import { FloorQuestionRow } from './FloorQuestionRow';

/** M9-9 9d (spec §3, §7, §8): the two-area card in the floor tab, the plan outline, the stepper, the read-only zone and the zones hint. */
const mocks = vi.hoisted(() => ({ fetchProducts: vi.fn() }));
vi.mock('../match/match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), matchWebEnabled: () => true }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CERAMIC = floorAnswerMember('CERAMIC');
const surfaceProduct = (id: string, name: string) => product(id, { name, anchorType: 'SURFACE', kind: 'SURFACE', surface: { targets: ['FLOOR'], priceUnit: 'M2' } as never });
const ceramic = surfaceProduct(CERAMIC.productId, 'Porselen Karo 60×60 – Bej');
const laminate = surfaceProduct(DEFAULT_FLOOR_SURFACE_PRODUCT_ID, 'Lamine Görünüm Parke – Açık Meşe Tonu');
const DEFAULT: MaterialRef = { key: BUILTIN_FLOOR_KEY, productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID };

const RECT = rectangularRoomPolygon(8, 5);
function onWall(wall: number, id: string, category: string, along: number, width: number): CapturedObject {
  const w = wallsOf(RECT)[wall]!;
  const c = along + width / 2;
  return {
    id, category, source: 'ROOMPLAN', width, depth: 0.6, height: 0.9, visible: true, userCorrected: false,
    position: { x: w.start[0] + w.dir[0] * c + w.inwardNormal[0] * 0.3, y: 0, z: w.start[1] + w.dir[1] * c + w.inwardNormal[1] * 0.3 },
    rotationY: Math.atan2(w.inwardNormal[0], w.inwardNormal[1]),
  };
}
const SALON = scanRoom(
  [onWall(2, 'cab1', 'storage.cabinet', 5.2, 0.8), onWall(2, 'oven', 'appliances.oven', 6.0, 0.6), onWall(2, 'cab2', 'storage.cabinet', 6.6, 1.4), onWall(3, 'dw', 'appliances.dishwasher', 0.2, 0.6)],
  { floorPolygon: RECT },
);

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const state = () => useEditorStore.getState();
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const click = async (el: HTMLElement | null) => { if (!el) throw new Error('no element'); await act(async () => { el.click(); }); await flush(); };
const onOther = vi.fn();
const kitchen = () => q('[data-testid="floor-question-kitchen-tab"]');
const zone = () => storedKitchenZone(state().scene!);

async function mount(opts: { scene?: SceneDocument; zones?: boolean; banner?: boolean } = {}) {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 2, room: SALON, scene: opts.scene ?? { ...emptyScene('room'), floor: DEFAULT }, products: [laminate, ceramic], designZonesEnabled: opts.zones ?? true });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT', readOnly: false });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf([]), runId: 'r1', status: 'READY', stale: false, disabled: false });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nextProvider i18n={i18n}>
          {opts.banner && <MatchBanner />}
          <FloorQuestionRow host="tab" onOther={onOther} />
          <svg data-testid="plan"><FloorQuestionPlanOutline /></svg>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubEnv('VITE_FLOOR_QUESTION', '1');
  i18n = await testI18n('tr');
  resetMatchQueueForTests();
  window.localStorage.clear();
  useFloorMemory.getState().reset();
  useFloorQuestionUi.setState({ pickArea: 'floor' });
  onOther.mockReset();
  mocks.fetchProducts.mockReset().mockImplementation(async (ids: string[]) => [ceramic, laminate].filter((p) => ids.includes(p.id)));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('two areas (§3.2, §7)', () => {
  it('the salon and the kitchen each have a labelled group of aria-pressed chips; the plan outlines the proposed kitchen; no stepper before the answer', async () => {
    await mount();
    const groups = [...host.querySelectorAll<HTMLElement>('[role="group"]')];
    const label = (g: HTMLElement) => document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent;
    expect(groups.map(label)).toEqual(['Salon tarafı', 'Mutfak tarafı']);
    expect([...groups[1]!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Parke', 'Seramik', 'Halıfleks', 'Diğer', 'Salonla aynı']);
    expect([...groups[1]!.querySelectorAll('button')].every((b) => b.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(kitchen()?.dataset.state).toBe('open');
    expect(q('[data-testid="floor-question-kitchen-outline"]')).not.toBeNull();
    expect(q('[data-testid="floor-question-kitchen-outline"]')?.dataset.stored).toBeUndefined();
    expect(q('[data-testid="floor-kitchen-stepper"]')).toBeNull();
  });

  it('answering the salon leaves the kitchen open, and the floor still counts (banner)', async () => {
    await mount({ banner: true });
    expect(q('[data-testid="match-banner"]')?.textContent).toBe('Zemin türünü seçebilirsiniz');
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    expect(state().scene!.floor.productId).toBe(CERAMIC.productId);
    expect(kitchen()?.dataset.state).toBe('open');
    expect(q('[data-testid="match-banner"]')?.textContent).toBe('Zemin türünü seçebilirsiniz');
    await click(q('[data-testid="floor-kitchen-keep"]'));
    expect(kitchen()?.dataset.state).toBe('kept');
    expect(q('[data-testid="match-banner"]')).toBeNull();
  });

  it('the kitchen answer writes the zone; steps join its history entry; one "Geri al" reverts all', async () => {
    await mount();
    const past = state().past.length;
    await click(q('[data-testid="floor-kitchen-CERAMIC"]'));
    expect(zone()?.finish?.productId).toBe(CERAMIC.productId);
    expect(kitchen()?.dataset.state).toBe('answered');
    expect(q('[data-testid="floor-kitchen-CERAMIC"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(q('[data-testid="floor-kitchen-CERAMIC"]'));
    expect(q('[data-testid="floor-kitchen-status"]')?.textContent).toContain('Mutfak zemini değişti: Porselen Karo 60×60 – Bej');
    expect(q('[data-testid="floor-question-kitchen-outline"]')?.dataset.stored).toBe('true');
    // The salon is untouched and stays open.
    expect(state().scene!.floor).toEqual(DEFAULT);
    expect(q('[data-testid="floor-question-tab"]')?.dataset.state).toBe('open');
    expect(zone()?.name).toBe('Mutfak');
    const stepper = q('[data-testid="floor-kitchen-stepper"]');
    expect(stepper?.dataset.step).toBe('2');
    expect(q('[data-testid="floor-kitchen-area"]')?.textContent).toMatch(/^Mutfak alanı: \d+,\d m²$/);
    const before = q('[data-testid="floor-kitchen-area"]')?.textContent;
    await click(q('[data-testid="floor-kitchen-widen"]'));
    // The amended step announces the answer and the new area together.
    expect(q('[data-testid="floor-kitchen-status"]')?.textContent).toMatch(/Mutfak zemini değişti: Porselen Karo 60×60 – Bej · Mutfak alanı değişti: \d+,\d m²/);
    expect(q('[data-testid="floor-kitchen-area"]')?.textContent).not.toBe(before);
    expect(document.activeElement).toBe(q('[data-testid="floor-kitchen-widen"]'));
    await click(q('[data-testid="floor-kitchen-widen"]'));
    expect(q('[data-testid="floor-kitchen-stepper"]')?.dataset.step).toBe('4');
    expect(state().past.length).toBe(past + 1);
    await click(q('[data-testid="floor-kitchen-undo"]'));
    expect(zone()).toBeUndefined();
    expect(kitchen()?.dataset.state).toBe('open');
    expect(state().past.length).toBe(past);
  });

  it('"Salonla aynı" closes the kitchen without a zone; "Tek zemin yap" removes a stored one', async () => {
    await mount();
    await click(q('[data-testid="floor-kitchen-same"]'));
    expect(kitchen()?.dataset.state).toBe('same');
    expect(q('[data-testid="floor-kitchen-same"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(zone()).toBeUndefined();
    await click(q('[data-testid="floor-kitchen-CERAMIC"]'));
    expect(zone()).toBeDefined();
    await click(q('[data-testid="floor-kitchen-single"]'));
    expect(zone()).toBeUndefined();
    expect(kitchen()?.dataset.state).toBe('same');
    expect(q('[data-testid="floor-kitchen-status"]')?.textContent).toContain('Zemin yeniden tek parça.');
  });

  it('the kitchen\'s "Diğer" opens the host\'s picker for the kitchen side', async () => {
    await mount();
    await click(q('[data-testid="floor-kitchen-OTHER"]'));
    expect(onOther).toHaveBeenCalledTimes(1);
    expect(useFloorQuestionUi.getState().pickArea).toBe('kitchen');
    await click(q('[data-testid="floor-answer-OTHER"]'));
    expect(useFloorQuestionUi.getState().pickArea).toBe('floor');
  });

  it('a hand-edited zone hides the stepper', async () => {
    await mount();
    await click(q('[data-testid="floor-kitchen-CERAMIC"]'));
    const z = zone()!;
    await act(async () => {
      state().commit((s) => ({ ...s, designZones: [{ ...z, polygon: z.polygon.map(([x, zz], i) => (i === 0 ? [x, zz - 0.3] : [x, zz])) } as never] }));
    });
    expect(q('[data-testid="floor-kitchen-stepper"]')).toBeNull();
    expect(q('[data-testid="floor-kitchen-single"]')).not.toBeNull();
  });
});

it('the stepper hands the focus to the other button when the end is reached', async () => {
  await mount();
  await click(q('[data-testid="floor-kitchen-CERAMIC"]'));
  for (let i = 0; i < 6 && !(q('[data-testid="floor-kitchen-widen"]') as HTMLButtonElement).disabled; i++) await click(q('[data-testid="floor-kitchen-widen"]'));
  expect((q('[data-testid="floor-kitchen-widen"]') as HTMLButtonElement).disabled).toBe(true);
  expect(document.activeElement).toBe(q('[data-testid="floor-kitchen-narrow"]'));
});

describe('zones unavailable (§3.4)', () => {
  it('no stored zone and zones off: one area with the hint', async () => {
    await mount({ zones: false });
    expect(kitchen()).toBeNull();
    expect(q('[data-testid="floor-question-nozones"]')?.textContent).toBe('Mutfak için ayrı zemin bu ortamda seçilemiyor.');
    expect(q('[data-testid="floor-question-kitchen-outline"]')).toBeNull();
    expect(host.querySelectorAll('[role="group"]').length).toBe(1);
  });

  it('a stored zone with zones off: read-only, its answer and only "Tek zemin yap", which removes it', async () => {
    await mount();
    await click(q('[data-testid="floor-kitchen-CERAMIC"]'));
    const saved = state().scene!;
    act(() => root.unmount());
    root = createRoot(host);
    await mount({ scene: saved, zones: false });
    expect(kitchen()?.dataset.readonly).toBe('true');
    // R6: the row still shows its answer, with the note beside it.
    expect(q('[data-testid="floor-question-kitchen-line"]')?.textContent).toBe('Yanıtınız: Seramik · Porselen Karo 60×60 – Bej');
    expect(q('[data-testid="floor-question-kitchen-readonly"]')?.textContent).toContain('tek zemine dönebilirsiniz');
    expect(kitchen()?.querySelector('[role="group"]')).toBeNull();
    expect(q('[data-testid="floor-kitchen-stepper"]')).toBeNull();
    expect(q('[data-testid="floor-kitchen-keep"]')).toBeNull();
    expect(q('[data-testid="floor-kitchen-change"]')).toBeNull();
    await click(q('[data-testid="floor-kitchen-single"]'));
    expect(zone()).toBeUndefined();
    expect(state().scene!.designZones).toBeUndefined();
  });

  it('with the flag off nothing renders, the outline neither', async () => {
    vi.stubEnv('VITE_FLOOR_QUESTION', '');
    await mount();
    expect(q('[data-testid="floor-question-tab"]')).toBeNull();
    expect(q('[data-testid="floor-question-kitchen-outline"]')).toBeNull();
    expect(FLOORQ_KITCHEN_ZONE_ID).toBe('floorq-kitchen');
  });
});
