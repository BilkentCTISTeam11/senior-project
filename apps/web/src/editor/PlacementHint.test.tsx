// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { emptyScene, type RaisedArea, type RoomDocument } from '@keyif/scene-schema';
import { resolveFloorPlacement } from '@keyif/scene-engine';
import { FloorPlanView } from './FloorPlanView';
import { PlacementHintText, STEPPED_HINT_MS } from './PlacementHintText';
import { useEditorStore } from './editor.store';
import { room as flatRoom } from './recessTestKit';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (k: string) => k }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const podium: RaisedArea = { id: 'P', x: 3, z: 0, width: 3, depth: 6, elevation: 0.15 };
const room: RoomDocument = { ...flatRoom, raisedAreas: [podium] };
/** The edge the engine itself reports for an item pulled flush to the podium's west riser. */
const westEdge = resolveFloorPlacement({ room, footprint: { cx: 2.72, cz: 3, width: 0.5, depth: 0.5, rotationY: 0 }, attract: true }).edge!;

beforeEach(() => useEditorStore.setState({ placementHint: null }));
const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  useEditorStore.setState({ placementHint: null });
  document.body.innerHTML = '';
});

function mount(node: ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return { host, root };
}

describe('placement hint: 2D plan highlight', () => {
  const line = (host: HTMLElement) => host.querySelector('[data-testid="placement-hint-plan"]');

  it('adds nothing without a hint, and nothing for stepped / blocked (the legacy plan is unchanged)', () => {
    useEditorStore.setState({ room, scene: emptyScene('r1') });
    const { host } = mount(<FloorPlanView />);
    expect(line(host)).toBeNull();
    const legacy = host.innerHTML;
    act(() => useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 1 } }));
    expect(host.innerHTML).toBe(legacy);
    act(() => useEditorStore.setState({ placementHint: { kind: 'blocked', seq: 2 } }));
    expect(host.innerHTML).toBe(legacy);
  });

  it('a flat room (no raised areas) renders nothing extra, with no hint and with any hint kind', () => {
    useEditorStore.setState({ room: flatRoom, scene: emptyScene('r1') });
    const { host } = mount(<FloorPlanView />);
    const legacy = host.innerHTML;
    for (const hint of [
      { kind: 'magnet' as const, edge: { areaId: 'P', ring: 0, index: 0 }, seq: 1 },
      { kind: 'stepped' as const, seq: 2 },
      { kind: 'blocked' as const, seq: 3 },
    ]) {
      act(() => useEditorStore.setState({ placementHint: hint }));
      expect(host.querySelector('[data-testid^="placement-hint"]')).toBeNull();
      expect(host.innerHTML).toBe(legacy);
    }
    const text = mount(<PlacementHintText />);
    act(() => useEditorStore.setState({ placementHint: null }));
    expect(text.host.textContent).toBe('');
  });

  it('draws the held edge as one accent line while magneted and removes it on release', () => {
    useEditorStore.setState({ room, scene: emptyScene('r1') });
    const { host } = mount(<FloorPlanView />);
    const legacy = host.innerHTML;
    act(() => useEditorStore.setState({ placementHint: { kind: 'magnet', edge: westEdge, seq: 1 } }));
    expect(host.querySelectorAll('[data-testid="placement-hint-plan"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="placement-hint-plan"]')!.getAttribute('pointer-events')).toBe('none');
    const els = host.querySelectorAll('[data-testid="placement-hint-plan-piece"]');
    expect(els).toHaveLength(1);
    const el = els[0]!;
    expect(el.tagName.toLowerCase()).toBe('line');
    expect(el.getAttribute('stroke')).toBe('#c9643a');
    expect(el.getAttribute('stroke-width')).toBe('3');
    expect(Number(el.getAttribute('x1'))).toBeCloseTo(3, 9);
    expect(Number(el.getAttribute('x2'))).toBeCloseTo(3, 9);
    expect(Math.abs(Number(el.getAttribute('y2')) - Number(el.getAttribute('y1')))).toBeCloseTo(6, 9);
    act(() => useEditorStore.setState({ placementHint: null }));
    expect(line(host)).toBeNull();
    expect(host.innerHTML).toBe(legacy);
  });

  it('draws nothing for a stale hint whose edge the room no longer has', () => {
    useEditorStore.setState({ room, scene: emptyScene('r1') });
    const { host } = mount(<FloorPlanView />);
    act(() => useEditorStore.setState({ placementHint: { kind: 'magnet', edge: { areaId: 'gone', ring: 0, index: 0 }, seq: 1 } }));
    expect(line(host)).toBeNull();
  });
});

describe('placement hint: stepped / blocked text', () => {
  afterEach(() => {
    vi.useRealTimers();
    useEditorStore.setState({ dragging: false });
  });

  it('shows the stepped and blocked texts and nothing for no hint, a magnet or a joinery hold; clears on release', () => {
    useEditorStore.setState({ dragging: true });
    const { host } = mount(<PlacementHintText />);
    expect(host.textContent).toBe('');
    act(() => useEditorStore.setState({ placementHint: { kind: 'magnet', edge: { areaId: 'P', ring: 0, index: 0 }, seq: 1 } }));
    expect(host.textContent).toBe('');
    act(() => useEditorStore.setState({ placementHint: { kind: 'joinery', seq: 2 } }));
    expect(host.textContent).toBe('');
    act(() => useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 3 } }));
    expect(host.querySelector('[data-testid="placement-hint-stepped"]')!.textContent).toBe('editor.placement.stepped');
    act(() => useEditorStore.setState({ placementHint: { kind: 'blocked', seq: 4 } }));
    expect(host.querySelector('[data-testid="placement-hint-blocked"]')!.textContent).toBe('editor.placement.blockedStraddle');
    expect(host.querySelector('[data-testid="placement-hint-stepped"]')).toBeNull();
    // `blocked` follows the store: it is gone as soon as the hint is (the remembered step shows again until it times out or the drag ends).
    act(() => useEditorStore.setState({ placementHint: null }));
    expect(host.querySelector('[data-testid="placement-hint-blocked"]')).toBeNull();
    act(() => useEditorStore.setState({ dragging: false }));
    expect(host.textContent).toBe('');
  });

  it('keeps stepped for ~1 s over the next hint-less move, restarts on a second step, and drops it at once on release', () => {
    vi.useFakeTimers();
    useEditorStore.setState({ dragging: true });
    const { host } = mount(<PlacementHintText />);
    const stepped = () => host.querySelector('[data-testid="placement-hint-stepped"]');
    act(() => useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 1 } }));
    expect(stepped()).not.toBeNull();
    // The next pointer move is ON_LEVEL: the store clears the hint, the text stays.
    act(() => useEditorStore.setState({ placementHint: null }));
    expect(stepped()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(STEPPED_HINT_MS - 100));
    expect(stepped()).not.toBeNull();
    // A second step restarts the time.
    act(() => useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 2 } }));
    act(() => useEditorStore.setState({ placementHint: null }));
    act(() => void vi.advanceTimersByTime(STEPPED_HINT_MS - 100));
    expect(stepped()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(150));
    expect(stepped()).toBeNull();
    // Release clears at once, before the time has passed.
    act(() => useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 3 } }));
    act(() => useEditorStore.setState({ placementHint: null }));
    expect(stepped()).not.toBeNull();
    act(() => useEditorStore.setState({ dragging: false }));
    expect(stepped()).toBeNull();
  });

  it('a blocked hint wins over a remembered stepped one, and a joinery hold silences it', () => {
    vi.useFakeTimers();
    useEditorStore.setState({ dragging: true });
    const { host } = mount(<PlacementHintText />);
    act(() => useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 1 } }));
    act(() => useEditorStore.setState({ placementHint: { kind: 'blocked', seq: 2 } }));
    expect(host.querySelector('[data-testid="placement-hint-blocked"]')).not.toBeNull();
    act(() => useEditorStore.setState({ placementHint: { kind: 'joinery', seq: 3 } }));
    expect(host.textContent).toBe('');
  });

  it('has both strings in tr and en, and they are real text, not the key', () => {
    for (const locale of [en, tr] as { editor: { placement: Record<string, string> } }[]) {
      for (const key of ['stepped', 'blockedStraddle']) {
        const text = locale.editor.placement[key];
        expect(text).toBeTruthy();
        expect(text).not.toBe(key);
        expect(text).not.toBe(`editor.placement.${key}`);
      }
    }
    expect(en.editor.placement.stepped).not.toBe(tr.editor.placement.stepped);
    expect(en.editor.placement.blockedStraddle).not.toBe(tr.editor.placement.blockedStraddle);
  });
});
