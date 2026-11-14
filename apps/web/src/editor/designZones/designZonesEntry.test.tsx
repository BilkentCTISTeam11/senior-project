// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { oak, surfaceRoom } from '../surfaceProducts.fixtures';
import { ShellSelectionToolbar } from '../ShellSelectionToolbar';
import { CostSheet } from '../sheets/CostSheet';
import { designZonesEditEnabled } from './designZonesGate';
import { createZone, rectPolygon, setZoneFinish } from './designZoneActions';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from './designZones.store';

vi.mock('../../rooms/rooms.api', () => ({ useUpdateRoom: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
} as unknown as typeof ResizeObserver;

let root: Root;
let host: HTMLDivElement;
const ed = () => useEditorStore.getState();
const render = (node: React.ReactNode) =>
  act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>
      </MemoryRouter>,
    );
  });
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  resetDesignZoneEditForTests();
  ed().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: surfaceRoom, scene: emptyScene('r'), products: [oak], designZonesEnabled: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
});

describe('the gate', () => {
  it('is off unless VITE_DESIGN_ZONES_EDIT is "1" (default off)', () => {
    expect(designZonesEditEnabled()).toBe(false);
    expect(designZonesEditEnabled('')).toBe(false);
    expect(designZonesEditEnabled('0')).toBe(false);
    expect(designZonesEditEnabled('1')).toBe(true);
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    expect(designZonesEditEnabled()).toBe(true);
  });
});

describe('"Bölgele" in the floor / ceiling toolbar', () => {
  it('flag off: the toolbar is exactly today\'s (no zone button) for a floor and for a ceiling', async () => {
    for (const kind of ['floor', 'ceiling'] as const) {
      act(() => ed().selectShell({ kind }));
      await render(<ShellSelectionToolbar />);
      expect(button('editor.design.enter')).toBeNull();
      expect(host.querySelector('[data-testid="shell-selection-label"]')).not.toBeNull();
    }
  });

  it('flag on but features.designZones off: no button', async () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    act(() => useEditorStore.setState({ designZonesEnabled: false }));
    act(() => ed().selectShell({ kind: 'floor' }));
    await render(<ShellSelectionToolbar />);
    expect(button(i18n.t('editor.design.enter'))).toBeNull();
  });

  it('flag on and feature on: the button opens the zone panel for the floor / the ceiling (the sheet slot stays free)', async () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    act(() => ed().selectShell({ kind: 'floor' }));
    await render(<ShellSelectionToolbar />);
    expect(button('Bölgele')).not.toBeNull();
    await act(async () => void button('Bölgele')!.click());
    expect(useDesignZoneEdit.getState().surface).toBe('FLOOR');
    expect(ed().sheet).toBeNull();
    act(() => ed().selectShell({ kind: 'ceiling' }));
    await render(<ShellSelectionToolbar />);
    await act(async () => void button('Bölgele')!.click());
    expect(useDesignZoneEdit.getState().surface).toBe('CEILING');
  });
});

describe('cost sheet zone lines', () => {
  const zonedCost = async () => {
    act(() => void useDesignZoneEdit.getState().open('FLOOR'));
    let id: string | null = null;
    act(() => {
      id = createZone('FLOOR', rectPolygon([0, 0], [2, 1.5]));
    });
    act(() => void setZoneFinish(id!, { key: 'floor/oak-light', productId: oak.id }));
    await render(<CostSheet onClose={() => {}} />);
    return id!;
  };

  it('the priced zone is a surface cost line with its zone id and net area (the zone merges into the product line)', async () => {
    await zonedCost();
    const line = host.querySelector('[data-testid="surface-cost-line"]');
    expect(line).not.toBeNull();
    expect(line!.textContent).toContain('Meşe parke');
    expect(line!.textContent).toContain('3,00'); // 2 x 1.5 m2 of the zone; the rest of the floor keeps the base finish
  });

  it('flag off: no zone label under the line (today\'s cost sheet text)', async () => {
    await zonedCost();
    expect(host.querySelector('[data-testid="surface-cost-zone"]')).toBeNull();
  });

  it('flag on: "Bölge: <name>" under the line; a named zone shows its name', async () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    const id = await zonedCost();
    expect(host.querySelector('[data-testid="surface-cost-zone"]')!.textContent).toBe('Bölge: Bölge 1');
    act(() => void ed().commit((s) => ({ ...s, designZones: s.designZones!.map((z) => (z.id === id ? { ...z, name: 'Tezgâh önü' } : z)) as never })));
    await render(<CostSheet onClose={() => {}} />);
    expect(host.querySelector('[data-testid="surface-cost-zone"]')!.textContent).toBe('Bölge: Tezgâh önü');
  });
});
