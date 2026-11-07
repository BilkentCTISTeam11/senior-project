// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacementIssue, ValidationResult } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import { EditorAnnouncements } from './capturedAccessibility';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { IssuePills, IssuesStatusButton, useIssueNoticeClock, useVisibleIssueIds } from './IssueNotices';
import { ISSUE_NOTICE_MS, useIssueNoticeStore } from './issueFreshness';
import { IssuesSheet } from './sheets/IssuesSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const product = (id: string, name: string) =>
  ({
    id, slug: id, name, price: 0, currency: 'TRY', width: 1, depth: 1, height: 1, anchorType: 'FLOOR', fixtureType: 'NONE',
    thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], asset: null,
    assetVersions: [],
  }) as unknown as EditorProduct;
const item = (id: string, productId: string, x: number): PlacedItem => ({
  id, productId, assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z: 1 }, rotationY: 0,
});
const room = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7, capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  openings: [{ id: 'door-1', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
} as unknown as RoomDocument;
const issue = (code: string, itemIds: string[], severity: 'BLOCK' | 'WARNING' = 'WARNING', details?: PlacementIssue['details']) =>
  ({ code, severity, itemIds, message: code, details }) as PlacementIssue;
const swing = issue('DOOR_SWING', ['chair'], 'BLOCK');
const overlap = issue('ITEM_OVERLAP', ['chair', 'sofa']);
const walkway = issue('WALKWAY_CLEARANCE', []);
/** jsdom has no PointerEvent: a mouse event carrying `pointerType` is what React's pointer enter/leave reads. */
const pointerEvent = (type: string, pointerType: string, relatedTarget: EventTarget | null = null) =>
  Object.assign(new MouseEvent(type, { bubbles: true, relatedTarget }), { pointerType });
const setIssues = (issues: PlacementIssue[]) =>
  act(() => useEditorStore.setState({ validation: { ok: !issues.some((i) => i.severity === 'BLOCK'), issues, clearances: [] } as unknown as ValidationResult }));

function Harness() {
  useIssueNoticeClock();
  const sheet = useEditorStore((s) => s.sheet);
  return (
    <>
      <EditorAnnouncements />
      <IssuesStatusButton />
      <IssuePills />
      {sheet === 'issues' && <IssuesSheet onClose={() => useEditorStore.getState().openSheet(null)} />}
    </>
  );
}

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let i18n: I18n;
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T & HTMLElement>(sel);
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];

beforeEach(async () => {
  vi.useFakeTimers();
  i18n = await testI18n('tr');
  useEditorStore.getState().load({
    designId: 'd', roomId: 'r', name: 'D', version: 1, room,
    scene: { ...emptyScene('r'), items: [item('chair', 'c', 1), item('sofa', 's', 3)] },
    products: [product('c', 'Sandalye'), product('s', 'Kanepe')],
  });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, readOnly: false, validation: { ok: true, issues: [], clearances: [] } as unknown as ValidationResult });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<I18nextProvider i18n={i18n}><Harness /></I18nextProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('IssuesStatusButton', () => {
  it('is hidden with no issue, red with any BLOCK, amber with warnings only', () => {
    expect(q('[data-testid="issues-button"]')).toBeNull();
    setIssues([overlap]);
    expect(q('[data-testid="issues-button"]')!.dataset.tone).toBe('warning');
    expect(q('[data-testid="issues-button"]')!.getAttribute('aria-label')).toBe('1 uyarı');
    setIssues([swing, overlap]);
    const button = q('[data-testid="issues-button"]')!;
    expect(button.dataset.tone).toBe('danger');
    expect(button.getAttribute('aria-label')).toBe('1 hata, 1 uyarı');
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(q('[data-testid="issues-badge"]')!.textContent).toBe('2');
  });

  it('names "2 hata, 1 uyarı", caps the badge at 9+, and toggles the panel', () => {
    setIssues([swing, issue('ROOM_BOUNDARY', ['sofa'], 'BLOCK'), overlap]);
    expect(q('[data-testid="issues-button"]')!.getAttribute('aria-label')).toBe('2 hata, 1 uyarı');
    setIssues(Array.from({ length: 11 }, (_, n) => issue('ITEM_OVERLAP', [`x${n}`, 'y'])));
    expect(q('[data-testid="issues-badge"]')!.textContent).toBe('9+');
    act(() => q('[data-testid="issues-button"]')!.click());
    expect(useEditorStore.getState().sheet).toBe('issues');
    expect(q('[data-testid="issues-button"]')!.getAttribute('aria-expanded')).toBe('true');
    expect(q('[data-testid="issues-button"]')!.getAttribute('aria-controls')).toBe('editor-issues-panel');
    expect(q('#editor-issues-panel')).not.toBeNull();
    act(() => q('[data-testid="issues-button"]')!.click());
    expect(useEditorStore.getState().sheet).toBeNull();
  });

  it('is hidden in read-only and while walking', () => {
    setIssues([swing]);
    act(() => useEditorStore.setState({ readOnly: true }));
    expect(q('[data-testid="issues-button"]')).toBeNull();
    act(() => useEditorStore.setState({ readOnly: false, cameraMode: 'WALKTHROUGH' }));
    expect(q('[data-testid="issues-button"]')).toBeNull();
    act(() => useEditorStore.setState({ cameraMode: 'FLOOR_PLAN' }));
    expect(q('[data-testid="issues-button"]')).not.toBeNull();
  });
});

describe('IssuePills', () => {
  it('a design opened with issues is quiet; a new issue shows a pill that goes after 8 s', () => {
    // Re-load with issues present: the first validation is a baseline.
    act(() => useIssueNoticeStore.getState().reset());
    setIssues([overlap]);
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(0);
    setIssues([overlap, swing]);
    expect(qa('[data-testid="issue-pill"]').map((p) => p.dataset.severity)).toEqual(['BLOCK']);
    act(() => vi.advanceTimersByTime(ISSUE_NOTICE_MS - 10));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(1);
    act(() => vi.advanceTimersByTime(11));
    // Fading for 300 ms (hidden from assistive technology), then unmounted.
    expect(q('[data-testid="issue-pill"]')!.getAttribute('aria-hidden')).toBe('true');
    act(() => vi.advanceTimersByTime(310));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(0);
    // The button still lists them.
    expect(q('[data-testid="issues-button"]')!.getAttribute('aria-label')).toBe('1 hata, 1 uyarı');
  });

  it('hover and focus pause; leaving gives the full 8 s again', () => {
    setIssues([swing]);
    const pill = q('[data-testid="issue-pill"]')!;
    act(() => pill.dispatchEvent(pointerEvent('pointerover', 'mouse')));
    act(() => vi.advanceTimersByTime(20_000));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(1);
    act(() => pill.dispatchEvent(pointerEvent('pointerout', 'mouse', document.body)));
    act(() => vi.advanceTimersByTime(ISSUE_NOTICE_MS - 100));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(1);
    act(() => pill.focus());
    act(() => vi.advanceTimersByTime(20_000));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(1);
    act(() => pill.blur());
    act(() => vi.advanceTimersByTime(ISSUE_NOTICE_MS - 100));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(1);
    act(() => vi.advanceTimersByTime(110));
    act(() => vi.advanceTimersByTime(310));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(0);
  });

  it('shows at most 2 BLOCK + 2 WARNING pills, BLOCK first', () => {
    setIssues([
      issue('ITEM_OVERLAP', ['a', 'b']), issue('ITEM_OVERLAP', ['c', 'd']), issue('ITEM_OVERLAP', ['e', 'f']),
      issue('DOOR_SWING', ['a'], 'BLOCK'), issue('DOOR_SWING', ['b'], 'BLOCK'), issue('DOOR_SWING', ['c'], 'BLOCK'),
    ]);
    expect(qa('[data-testid="issue-pill"]').map((p) => p.dataset.severity)).toEqual(['BLOCK', 'BLOCK', 'WARNING', 'WARNING']);
  });

  it('announces each diff once, naming at most two issues', () => {
    const announcer = () => q('[data-testid="issue-announcer"]')!.textContent;
    setIssues([swing]);
    expect(announcer()).toBe(`Yeni sorun: ${i18n.t('editor.issues.DOOR_SWING')}`);
    setIssues([swing, overlap, walkway, issue('ROOM_BOUNDARY', ['sofa'], 'BLOCK')]);
    expect(announcer()).toMatch(/^3 yeni sorun: .+; .+$/);
    expect(announcer()!.split('; ')).toHaveLength(2);
  });

  it('re-announces an identical message (new node per diff) and keeps the text snapshot', () => {
    const announcer = () => q('[data-testid="issue-announcer"]')!;
    setIssues([swing]);
    const first = announcer().firstElementChild;
    const text = announcer().textContent;
    setIssues([]);
    setIssues([swing]);
    expect(announcer().textContent).toBe(text);
    expect(announcer().firstElementChild).not.toBe(first);
    // A product name changing later does not rewrite the announced text.
    setIssues([swing, walkway]);
    const before = announcer().textContent;
    act(() => useEditorStore.setState({ products: { ...useEditorStore.getState().products, c: product('c', 'Başka') } }));
    expect(announcer().textContent).toBe(before);
  });

  it('a touch pointer entering the pills does not pause; a mouse does', () => {
    setIssues([swing]);
    const pills = q('[data-testid="issue-pill"]')!;
    const fire = (type: string, pointerType: string) =>
      act(() => {
        pills.dispatchEvent(pointerEvent(type, pointerType));
      });
    fire('pointerover', 'touch');
    act(() => vi.advanceTimersByTime(ISSUE_NOTICE_MS + 10));
    act(() => vi.advanceTimersByTime(400));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(0);
    setIssues([]);
    setIssues([swing]);
    fire('pointerover', 'mouse');
    act(() => vi.advanceTimersByTime(ISSUE_NOTICE_MS + 800));
    expect(qa('[data-testid="issue-pill"]')).toHaveLength(1);
  });

  it('a pill tap opens the panel at that entry', () => {
    setIssues([swing]);
    act(() => q('[data-testid="issue-pill"]')!.click());
    expect(useEditorStore.getState().sheet).toBe('issues');
    expect(useIssueNoticeStore.getState().target?.key).toBe(q('[data-testid="issue-entry"]')!.dataset.key);
  });
});

describe('useVisibleIssueIds', () => {
  it('an open issues sheet marks every issue only while the panel is rendered (not walking)', () => {
    const seen = { blocked: new Set<string>(), warned: new Set<string>() };
    function Probe() {
      const ids = useVisibleIssueIds();
      useEffect(() => {
        seen.blocked = ids.blocked;
        seen.warned = ids.warned;
      });
      return null;
    }
    act(() => root.render(<I18nextProvider i18n={i18n}><Harness /><Probe /></I18nextProvider>));
    setIssues([swing]);
    act(() => useEditorStore.setState({ sheet: 'issues' }));
    act(() => useIssueNoticeStore.getState().reset());
    expect(seen.blocked.has('chair')).toBe(true);
    act(() => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    expect(seen.blocked.size).toBe(0);
  });
});

describe('IssuesSheet', () => {
  const open = () => act(() => useEditorStore.getState().openSheet('issues'));

  it('lists errors before warnings, focuses its heading, and shows the empty state', () => {
    setIssues([overlap, swing, walkway]);
    open();
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toBe('Sorunlar');
    expect(qa('[data-testid="issues-panel"] h3').map((h) => h.textContent)).toEqual(['Hatalar (1)', 'Uyarılar (2)']);
    expect(qa('[data-testid="issue-entry"]').map((e) => e.dataset.code)).toEqual(['DOOR_SWING', 'ITEM_OVERLAP', 'WALKWAY_CLEARANCE']);
    expect(qa('[data-testid="issue-entry"]')[1]!.textContent).toContain('Sandalye · Kanepe');
    setIssues([]);
    expect(q('[data-testid="issues-panel"]')!.textContent).toBe('Tasarımda sorun yok');
    expect(useEditorStore.getState().sheet).toBe('issues');
  });

  it('an entry tap selects the item, focuses the camera, keeps focus and the panel', () => {
    setIssues([swing, overlap]);
    open();
    const entry = qa('[data-testid="issue-entry"]')[1]!;
    const before = useEditorStore.getState().cameraRequest?.nonce ?? 0;
    act(() => entry.focus());
    act(() => entry.click());
    const s = useEditorStore.getState();
    expect(s.selectedId).toBe('chair');
    expect(s.cameraRequest).toEqual({ kind: 'focus', nonce: before + 1 });
    expect(s.sheet).toBe('issues');
    expect(document.activeElement).toBe(entry);
  });

  it('only selects in TOP_3D (no camera focus there)', () => {
    setIssues([swing]);
    act(() => useEditorStore.setState({ cameraMode: 'TOP_3D' }));
    open();
    const before = useEditorStore.getState().cameraRequest;
    act(() => q('[data-testid="issue-entry"]')!.click());
    expect(useEditorStore.getState().selectedId).toBe('chair');
    expect(useEditorStore.getState().cameraRequest).toBe(before);
  });

  it('lists one entry per opening above the ceiling; a tap selects the opening', () => {
    act(() => useEditorStore.setState({ room: { ...room, ceilingHeight: 2 } }));
    setIssues([issue('OPENING_ABOVE_CEILING', [], 'WARNING', { count: 1, headCm: 210, ceilingCm: 200 })]);
    open();
    const entry = q('[data-testid="issue-entry"]')!;
    expect(entry.tagName).toBe('BUTTON');
    expect(entry.textContent).toContain('Kapı, duvar 2');
    expect(q('[data-testid="issues-badge"]')!.textContent).toBe('1');
    act(() => entry.click());
    expect(useEditorStore.getState().selectedShell).toEqual({ kind: 'opening', id: 'door-1' });
  });

  it('an issue without items is text, not a button; a fixed issue leaves the list; Esc closes', async () => {
    setIssues([walkway, overlap]);
    open();
    const entries = qa('[data-testid="issue-entry"]');
    expect(entries.find((e) => e.dataset.code === 'WALKWAY_CLEARANCE')!.tagName).toBe('DIV');
    setIssues([walkway]);
    expect(qa('[data-testid="issue-entry"]').map((e) => e.dataset.code)).toEqual(['WALKWAY_CLEARANCE']);
    const { editorKeydown } = await import('./editorShortcuts');
    act(() => editorKeydown(new KeyboardEvent('keydown', { key: 'Escape' }), () => undefined));
    expect(useEditorStore.getState().sheet).toBeNull();
  });
});
