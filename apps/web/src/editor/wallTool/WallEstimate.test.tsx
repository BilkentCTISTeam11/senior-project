// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { WallTreatmentPrice, WallTreatmentPriceLine } from '@keyif/scene-engine';
import { emptyScene } from '@keyif/scene-schema';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { WallEstimateGroup } from './WallEstimate';

const line = (over: Partial<WallTreatmentPriceLine>): WallTreatmentPriceLine => ({ kind: 'lightLine', zoneId: 'z', kurus: 100_000, quantity: 2, unit: 'METRE', parts: {}, ...over });

describe('CV3-11 cost rows', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  afterEach(() => act(() => root.unmount()));
  it('names a light line by its type and wall, and a back-lit niche as such, never "niches"', async () => {
    await i18n.changeLanguage('en');
    useEditorStore.setState({
      room: { walls: [{ id: 'w0' }, { id: 'w1' }] } as never,
      scene: { ...emptyScene('r'), designZones: [{ id: 'gap', kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'w1', from: 0, to: 2, edge: 'CEILING' } }] } as never,
    });
    const walls: WallTreatmentPrice = {
      lines: [line({ zoneId: 'gap', lightType: 'SHADOW_GAP' }), line({ zoneId: 'cove', lightType: 'COVE' }), line({ zoneId: 'between', lightType: 'COVE_GAP' }), line({ kind: 'recessBackGlow', unit: 'M2', quantity: 1 })],
      low: 1,
      mid: 2,
      high: 3,
    } as WallTreatmentPrice;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => root.render(<WallEstimateGroup walls={walls} />));
    const rows = [...host.querySelectorAll('[data-testid="cost-estimate-wall-line"]')].map((r) => r.textContent);
    const group = (name: string) => host.querySelector(`[data-testid="cost-estimate-${name}"]`)!;
    expect(group('lighting').textContent).toContain('Concealed lighting (estimate)');
    expect(group('lighting').querySelectorAll('[data-testid="cost-estimate-wall-line"]')).toHaveLength(3);
    expect(group('walls').textContent).toContain('Back-lit niche');
    expect(group('walls').textContent).not.toContain('Cove');
    expect(rows[1]).toMatch(/^Shadow gap LED · .*2.* · 2\.00 m/);
    expect(rows[2]).toMatch(/^Cove LED · 2\.00 m/);
    expect(rows[3]).toMatch(/^Cove LED \(between steps\) · 2\.00 m/);
    expect(rows[0]).toMatch(/^Back-lit niche · 1\.00 m²/);
  });
});
