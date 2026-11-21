// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { emptyScene, type DesignZone } from '@keyif/scene-schema';
import { loadScene, room as flatRoom } from '../recessTestKit';
import { useEditorStore } from '../editor.store';
import { resetDesignZoneEditForTests } from '../designZones/designZones.store';
import { zonesOf } from '../designZones/designZoneActions';
import { DesignOpeningsPanel } from './DesignOpeningsPanel';
import { openingsOf } from './designOpeningActions';
import { designOpeningsEditEnabled } from './designOpeningsGate';
import { resetDesignOpeningEditForTests, useDesignOpeningEdit } from './designOpenings.store';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sky = (over: object = {}): DesignZone => ({ id: 's', kind: 'CEILING_OPENING', x: 3, z: 3, width: 1, depth: 1, rotationY: 0, wellDepth: 0.3, host: 'ROOF', ...over }) as DesignZone;
let root: Root;
let container: HTMLDivElement;
const ui = () => useDesignOpeningEdit.getState();
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click());
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
    el.blur();
  });

function mount(list: DesignZone[] = [], exposure: 'TOP' | 'COVERED' | 'UNKNOWN' | null = 'TOP', enabled = true) {
  resetDesignZoneEditForTests();
  resetDesignOpeningEditForTests();
  loadScene({ ...emptyScene('r'), ...(list.length ? { designZones: list } : {}), items: [] }, [], flatRoom);
  useEditorStore.setState({ designOpeningsEnabled: enabled, ceilingExposure: exposure, readOnly: false });
  act(() => ui().openPanel());
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<DesignOpeningsPanel />);
  });
}

beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
  vi.stubEnv('VITE_DESIGN_OPENINGS_EDIT', '1');
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  root = undefined as never;
  container = undefined as never;
  vi.unstubAllEnvs();
});

describe('gate', () => {
  it('needs its own flag AND the 8e flag; both default off', async () => {
    expect(designOpeningsEditEnabled('1', '1', true)).toBe(true);
    expect(designOpeningsEditEnabled('', '1', true)).toBe(false);
    expect(designOpeningsEditEnabled('1', '', true)).toBe(false);
    // the capability: undeclared (the production default) hides the editor even with both flags on
    expect(designOpeningsEditEnabled('1', '1', false)).toBe(false);
    expect(designOpeningsEditEnabled('1', '1')).toBe(false); // vitest does not set VITE_DECLARE_DESIGN_OPENINGS
    vi.unstubAllEnvs();
    expect(designOpeningsEditEnabled()).toBe(false);
  });
  it('renders nothing while features.designOpenings is off', async () => {
    mount([], 'TOP', false);
    expect(q('design-openings-panel')).toBeNull();
  });
});

describe('the "Işıklık ekle" tool by exposure', () => {
  it('TOP: enabled; it arms the plan tool', async () => {
    mount();
    const add = q('opening-tool-add') as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    await click(add);
    expect(ui().tool).toBe('add');
    expect(q('skylight-covered')).toBeNull();
  });
  it('UNKNOWN: enabled with the "Çatı katı mı?" question', async () => {
    mount([], 'UNKNOWN');
    expect((q('opening-tool-add') as HTMLButtonElement).disabled).toBe(false);
    expect(q('skylight-unknown')!.textContent).toBe('editor.issues.CEILING_OPENING_TOP_UNKNOWN');
  });
  it('no hint (an older API): greyed out with the question, unless the dev override declares the capability', async () => {
    mount([], null);
    expect((q('opening-tool-add') as HTMLButtonElement).disabled).toBe(true);
    expect(q('skylight-covered')!.textContent).toBe('editor.issues.CEILING_OPENING_TOP_UNKNOWN');
  });
  it('COVERED: greyed out and the reason is linked to the button', async () => {
    mount([], 'COVERED');
    const add = q('opening-tool-add') as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(add.getAttribute('aria-describedby')).toBe('skylight-covered');
    expect(q('skylight-covered')!.textContent).toBe('editor.issues.CEILING_OPENING_NOT_TOP_STOREY');
  });
});

describe('the selected skylight', () => {
  it('lists the room\'s skylights with the design badge and size; a row selects; the unpriced note is shown', async () => {
    mount([sky(), sky({ id: 't', x: 5, z: 5 })]);
    expect(qa('opening-row')).toHaveLength(2);
    expect(qa('opening-row')[0]!.textContent).toContain('100×100 cm');
    expect(q('opening-details')).toBeNull();
    await click(qa('opening-row')[0]!);
    expect(q('opening-details')).not.toBeNull();
    expect(q('opening-unpriced')!.textContent).toBe('editor.design.skylight.unpriced');
  });
  it('typed width / depth / well / splay in cm are one commit each; a bad value shows the range text', async () => {
    mount([sky()]);
    await click(qa('opening-row')[0]!);
    await type(q('opening-width') as HTMLInputElement, '150');
    expect(openingsOf(zonesOf())[0]!.width).toBe(1.5);
    await type(q('opening-well') as HTMLInputElement, '50');
    expect(openingsOf(zonesOf())[0]!.wellDepth).toBe(0.5);
    await type(q('opening-splay') as HTMLInputElement, '20');
    expect((openingsOf(zonesOf())[0] as { splay?: number }).splay).toBe(0.2);
    const before = useEditorStore.getState().past.length;
    await type(q('opening-depth') as HTMLInputElement, '20');
    expect(q('opening-panel-notice')!.getAttribute('data-code')).toBe('skylightRange');
    expect(useEditorStore.getState().past.length).toBe(before);
  });
  it('rotate +15, align, and delete (the list empties)', async () => {
    mount([sky()]);
    await click(qa('opening-row')[0]!);
    await click(q('opening-rot-plus'));
    expect(openingsOf(zonesOf())[0]!.rotationY).toBeCloseTo((15 * Math.PI) / 180, 3);
    await click(q('opening-align'));
    expect(openingsOf(zonesOf())[0]!.rotationY).toBeCloseTo(0, 6);
    await click(q('opening-delete'));
    expect(openingsOf(zonesOf())).toHaveLength(0);
    expect(q('skylight-empty')).not.toBeNull();
  });
  it('the 8th skylight disables the tool (design cap 8)', async () => {
    const list = Array.from({ length: 8 }, (_, i) => sky({ id: `s${i}`, x: 1 + (i % 4) * 1.5, z: i < 4 ? 1 : 4 }));
    mount(list);
    expect((q('opening-tool-add') as HTMLButtonElement).disabled).toBe(true);
  });
  it('the editor validation\'s own rule about the selected skylight (an item in the way) shows in red under it', async () => {
    mount([sky()]);
    await click(qa('opening-row')[0]!);
    act(() => useEditorStore.setState({ validation: { valid: false, issues: [{ code: 'CEILING_OPENING_ITEM', severity: 'BLOCK', itemIds: ['i'], message: 'm', details: { zoneId: 's', gapCm: 0, minCm: 5 } }] } as never }));
    expect(q('opening-issue')!.getAttribute('data-code')).toBe('CEILING_OPENING_ITEM');
  });
});
