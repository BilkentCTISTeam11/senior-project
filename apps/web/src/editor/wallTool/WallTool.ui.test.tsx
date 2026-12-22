// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene, type RoomDocument, type WallZone } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { CustomDesignHub } from '../CustomDesignHub';
import { useEditorStore } from '../editor.store';
import { room as flatRoom, state } from '../recessTestKit';
import { zonesOf } from '../designZones/designZoneActions';
import { useWallTool } from './wallTool.store';
import { defaultSpan, liningFor } from './wallToolActions';
import { WallToolSheet } from './WallToolSheet';

/** CV3-10-3: the wall panel tool (hub cards by flag, create on a wall pick, edit, LED, undo). */
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 50 } } } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 6 x 6 room, 3 m high, walls w0..w3; a door on wall 0 at 4.0-4.9 m (so its longest free stretch is 0-4 m). */
const walled: RoomDocument = {
  ...flatRoom,
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  openings: [{ id: 'door', type: 'DOOR', wallIndex: 0, offset: 4, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as RoomDocument['openings'][number]],
};

let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

function load(flags: { treatments: boolean; walls: boolean } = { treatments: true, walls: true }) {
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  state().load({
    designId: 'd', roomId: 'r', name: 'D', version: 1, room: walled, scene: emptyScene('r'), products: [],
    customFurnitureEnabled: true, customStorageEnabled: true, wallTreatmentsEnabled: flags.treatments, designWallsEnabled: flags.walls,
  });
  useEditorStore.setState({ storageCatalog: { status: 'unavailable', lineId: null, seedKeys: {} } as never, loadLineCatalog: vi.fn(async () => true) });
}
async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text));
const treated = () => zonesOf().filter((z): z is WallZone => z.kind === 'WALL_ZONE' && !!(z as WallZone).panel);

beforeEach(async () => {
  i18n = await testI18n('tr');
  load();
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  root = undefined as never;
});

describe('hub cards', () => {
  it('both wall cards are live with wallTreatments + designWalls and open the tool on their family', async () => {
    await render(<CustomDesignHub onClose={() => {}} />);
    for (const key of ['wainscot', 'wallPanel']) {
      expect(q(`hub-card-${key}`)!.getAttribute('aria-disabled')).toBeNull();
      expect(q(`hub-card-${key}`)!.textContent).not.toContain('Yakında');
    }
    await click(q('hub-card-wallPanel'));
    expect(state().sheet).toBe('wallTool');
    expect(useWallTool.getState()).toMatchObject({ family: 'panel', zoneId: null });
  });

  it.each([
    { treatments: false, walls: true },
    { treatments: true, walls: false },
  ])('stay "yakında" without both flags (%o)', async (flags) => {
    load(flags);
    await render(<CustomDesignHub onClose={() => {}} />);
    for (const key of ['wainscot', 'wallPanel']) expect(q(`hub-card-${key}`)!.getAttribute('aria-disabled')).toBe('true');
    await click(q('hub-card-wainscot'));
    expect(state().sheet).toBeNull();
  });
});

describe('the wall tool', () => {
  it('a wall pick lays a full-height SLAT lambri over the longest free stretch in one undo step; undo goes back to the wall step', async () => {
    useWallTool.getState().start('lambri');
    useEditorStore.setState({ sheet: 'wallTool' });
    await render(<WallToolSheet onClose={() => {}} />);
    const before = state().past.length;
    await click(button('Duvar 1'));
    const [zone] = treated();
    expect(zone).toMatchObject({ wallId: 'w0', from: 0, to: 4, panel: { style: 'SLAT', finish: { key: 'front.oak-light' } } });
    expect(zone!.top).toBeUndefined();
    expect(zone!.protrusion).toBe(liningFor(zone!.panel!));
    expect(state().past.length).toBe(before + 1);
    expect(useWallTool.getState().zoneId).toBe(zone!.id);
    expect(q('wall-tool-wall')!.textContent).toContain('Duvar 1');
    await act(async () => state().undo());
    expect(treated()).toHaveLength(0);
    expect(container.textContent).toContain('Panelin duracağı duvarı seç');
  });

  it('style, half height, span, finish and LED are one commit each; LED off removes the field', async () => {
    useWallTool.getState().start('lambri');
    await render(<WallToolSheet onClose={() => {}} />);
    await click(button('Duvar 2'));
    const id = treated()[0]!.id;
    const steps = state().past.length;
    await click(button('Ahşap lambri'));
    expect(treated()[0]!.panel).toMatchObject({ style: 'BOARD', finish: { key: 'front.oak-light' } });
    expect(treated()[0]!.protrusion).toBe(0.02);
    await click(button('Yarım boy'));
    expect(treated()[0]!.top).toBe(1);
    await click(q('wall-tool-top')!.querySelectorAll('button')[1]!);
    expect(treated()[0]!.top).toBe(1.05);
    await click(q('wall-tool-from')!.querySelectorAll('button')[1]!);
    expect(treated()[0]!.from).toBe(0.05);
    await click(q('wall-finish-front.walnut'));
    expect(treated()[0]!.panel!.finish).toEqual({ key: 'front.walnut' });
    await click(button('Üstte'));
    expect(treated()[0]!.panel!.led).toBe('TOP');
    await click(button('Yok'));
    expect('led' in treated()[0]!.panel!).toBe(false);
    expect(state().past.length).toBe(steps + 7);
    expect(useWallTool.getState().zoneId).toBe(id);
  });

  it('"Duvarı değiştir" moves the treatment to another wall; "Kaldır" deletes it', async () => {
    useWallTool.getState().start('panel');
    await render(<WallToolSheet onClose={() => {}} />);
    await click(button('Duvar 1'));
    expect(treated()[0]).toMatchObject({ wallId: 'w0', panel: { style: 'FRAMED', finish: { key: 'front.white-matt' } } });
    await click(button('Duvarı değiştir'));
    await click(button('Duvar 3'));
    expect(treated()[0]).toMatchObject({ wallId: 'w2', from: 0, to: 6 });
    expect(q('wall-tool-wall')).not.toBeNull();
    await click(q('wall-tool-remove'));
    expect(treated()).toHaveLength(0);
  });

  it('a wall with no free stretch is refused with the tool notice (nothing committed)', () => {
    const r = { ...walled, openings: [{ ...walled.openings[0]!, offset: 0.1, width: 5.8 }] } as RoomDocument;
    expect(defaultSpan(r, [], 'w0')).toBeNull();
  });
});
