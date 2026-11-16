// @vitest-environment jsdom
/** CV3-04 §8.9 (m2): the CostSheet's run rows, from the run-parts selector, read as optional and flag-gated. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { lineCatalog, lineProducts, PERF_PARTITION_ROOM, PERF_RUNS_ROOM, perfPartitionScene, perfRunsScene } from '../three/cabinetTestKit';
import { CostSheet } from './CostSheet';
import type { CostSummary } from '@keyif/scene-engine';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('CostSheet run rows (CV3-04 §8.9)', () => {
  let root: Root;
  let container: HTMLDivElement;
  const load = (customFurnitureEnabled: boolean, publicCost?: CostSummary) =>
    useEditorStore.getState().load({
      designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: perfRunsScene(),
      products: lineProducts(), templates: lineCatalog(), customFurnitureEnabled, ...(publicCost ? { readOnly: true, publicCost } : {}),
    });
  // 05a5d: with the estimate on, the worktop/plinth/cornice measures live in the estimate group (the quote-only rows are replaced).
  const rows = () => [
    ...container.querySelectorAll('[data-testid="cost-run-lines"] li'),
    ...[...container.querySelectorAll('[data-testid="cost-estimate-line"] > span:first-child')].filter((n) => /^(Tezgâh|Baza|Korniş)/.test(n.textContent!)),
  ].map((li) => li.textContent!.replace(/ · Dizi \d+, (Alt|Üst)$/, ''));
  const render = () => act(() => root.render(<MemoryRouter><CostSheet onClose={() => {}} /></MemoryRouter>));
  beforeEach(async () => {
    await i18n.changeLanguage('tr');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('lists the worktop, plinth and cornice quantities while custom furniture is on, with the line labels', () => {
    load(true);
    render();
    const list = rows();
    // Wall 3 (the L's joiner: the shared leg-B slab, one corner joint), the back wall (4.0 m: split once, owner at both
    // corners), wall 1 (the blind corner's joiner), then the three cornices.
    expect(list).toEqual([
      'Tezgâh · Meşe laminat · 2,15 m · 1 ek', 'Baza · Mat antrasit · 1,85 m',
      'Tezgâh · Meşe laminat · 4,00 m · 1 ek', 'Baza · Mat antrasit · 3,27 m',
      'Tezgâh · Meşe laminat · 0,63 m · 1 ek', 'Baza · Mat antrasit · 2,42 m',
      'Korniş · Mat beyaz · 0,60 m', 'Korniş · Mat beyaz · 3,32 m', 'Korniş · Mat beyaz · 0,52 m',
    ]);
  });

  it('04c review 8: a worktop without joints or cutouts lists neither ("0 ek" is noise)', () => {
    useEditorStore.getState().load({
      designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_PARTITION_ROOM, scene: perfPartitionScene(),
      products: lineProducts(), templates: lineCatalog(), customFurnitureEnabled: true,
    });
    render();
    expect(rows()).toContain('Tezgâh · Beyaz kuvars · 1,20 m');
  });

  it('shows nothing with the flag off, and reads a stored cost without runLines as none', () => {
    load(false);
    render();
    expect(rows()).toEqual([]);
    act(() => root.unmount());
    root = createRoot(container);
    const stored = { currency: 'TRY', surfaceLines: [], lines: [], configuredLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] } as CostSummary;
    load(true, stored);
    render();
    expect(rows()).toEqual([]);
  });
});
