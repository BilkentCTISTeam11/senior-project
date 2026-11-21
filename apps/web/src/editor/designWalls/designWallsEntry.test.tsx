// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type RoomDocument } from '@keyif/scene-schema';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { paint, surfaceRoom } from '../surfaceProducts.fixtures';
import { ShellSelectionToolbar } from '../ShellSelectionToolbar';
import { CostSheet } from '../sheets/CostSheet';
import { createWallZone, setLining, setWallZoneFinish } from './designWallActions';
import { resetDesignWallEditForTests, useDesignWallEdit } from './designWalls.store';
import { resetDesignZoneEditForTests } from '../designZones/designZones.store';

vi.mock('../../rooms/rooms.api', () => ({ useUpdateRoom: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
} as unknown as typeof ResizeObserver;

const walled = { ...surfaceRoom, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] } as RoomDocument;
const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 };

let root: Root;
let host: HTMLDivElement;
const ed = () => useEditorStore.getState();
const ui = () => useDesignWallEdit.getState();
const render = (node: React.ReactNode) =>
  act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>
      </MemoryRouter>,
    );
  });
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const load = (room: RoomDocument = walled, features: { walls?: boolean } = {}) =>
  ed().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [paint], designZonesEnabled: true, designWallsEnabled: features.walls ?? true });

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  resetDesignZoneEditForTests();
  resetDesignWallEditForTests();
  load();
  useEditorStore.setState({ sheet: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
});

describe('"Duvarı bölgele" on a selected wall', () => {
  it('flag off: the wall toolbar is exactly today\'s (material, add door, add window, deselect)', async () => {
    act(() => ed().selectShell({ kind: 'wall', index: 1 }));
    await render(<ShellSelectionToolbar />);
    expect(button('Duvarı bölgele')).toBeNull();
    expect(host.querySelectorAll('button').length).toBeGreaterThanOrEqual(4);
  });

  it('flag on but features.designWalls off: no button', async () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
    load(walled, { walls: false });
    act(() => ed().selectShell({ kind: 'wall', index: 1 }));
    await render(<ShellSelectionToolbar />);
    expect(button('Duvarı bölgele')).toBeNull();
  });

  it('the 8e flag missing too: no button (the wall editor needs the zone machinery)', async () => {
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
    act(() => ed().selectShell({ kind: 'wall', index: 1 }));
    await render(<ShellSelectionToolbar />);
    expect(button('Duvarı bölgele')).toBeNull();
  });

  it('flag on and feature on: the button opens the panel on THAT wall (its id), the sheet slot stays free', async () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
    act(() => ed().selectShell({ kind: 'wall', index: 2 }));
    await render(<ShellSelectionToolbar />);
    await act(async () => void button('Duvarı bölgele')!.click());
    expect(ui().open).toBe(true);
    expect(ui().wallId).toBe('w2');
    expect(ed().sheet).toBeNull();
  });

  it('a room without wall ids still opens the panel (it then explains the numbering)', async () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
    load(surfaceRoom);
    act(() => ed().selectShell({ kind: 'wall', index: 0 }));
    await render(<ShellSelectionToolbar />);
    await act(async () => void button('Duvarı bölgele')!.click());
    expect(ui().open).toBe(true);
    expect(ui().wallId).toBeNull();
  });
});

describe('a structure the design made (a full-height lining) in the toolbar', () => {
  const withLining = () => {
    act(() => {
      ui().openPanel('w0');
      const id = createWallZone('w0', { u0: 0.5, u1: 1.7, y0: 0, y1: 2.5 })!;
      setLining(id, 10);
      ui().close();
    });
  };

  it('a design structure has no material / settings buttons (they would edit nothing: it is not in room.structures); a real column keeps both', async () => {
    withLining();
    act(() => ed().selectShell({ kind: 'structure', id: `dz:${ed().scene!.designZones![0]!.id}` }));
    await render(<ShellSelectionToolbar />);
    expect(button(i18n.t('editor.shell.material'))).toBeNull();
    expect(button(i18n.t('editor.shell.settings'))).toBeNull();
    // a scanned column keeps today's toolbar
    load({ ...walled, structures: [column] } as RoomDocument);
    act(() => ed().selectShell({ kind: 'structure', id: 'col' }));
    await render(<ShellSelectionToolbar />);
    expect(button(i18n.t('editor.shell.material'))).not.toBeNull();
    expect(button(i18n.t('editor.shell.settings'))).not.toBeNull();
  });

  it('with the flag on, the structure toolbar offers "Duvarı bölgele": the panel opens on the lining\'s wall with the zone selected', async () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
    withLining();
    const zoneId = ed().scene!.designZones![0]!.id;
    act(() => ed().selectShell({ kind: 'structure', id: `dz:${zoneId}` }));
    await render(<ShellSelectionToolbar />);
    await act(async () => void button('Duvarı bölgele')!.click());
    expect(ui().wallId).toBe('w0');
    expect(ui().selectedId).toBe(zoneId);
  });
});

describe('cost sheet: wall zones', () => {
  it('a priced wall zone is a surface cost line with its zone label (flag on); without the flag the label is absent', async () => {
    act(() => {
      const id = createWallZone('w0', { u0: 0, u1: 2, y0: 0, y1: 2.5 })!;
      setWallZoneFinish(id, { key: 'wall/paint-white', productId: paint.id });
    });
    await render(<CostSheet onClose={() => {}} />);
    const line = host.querySelector('[data-testid="surface-cost-line"]');
    expect(line).not.toBeNull();
    expect(line!.textContent).toContain('Beyaz boya');
    expect(host.querySelector('[data-testid="surface-cost-zone"]')).toBeNull();
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    await render(<CostSheet onClose={() => {}} />);
    expect(host.querySelector('[data-testid="surface-cost-zone"]')!.textContent).toBe('Bölge: Bölge 1');
  });
});
