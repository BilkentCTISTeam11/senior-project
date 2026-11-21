import { describe, expect, it } from 'vitest';
import type { PlacementIssue } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import {
  emptyNotices,
  entryCounts,
  expireNotices,
  ISSUE_LEAVE_MS,
  ISSUE_NOTICE_MS,
  issueEntries,
  issueNoticeKey,
  nextNoticeDeadline,
  pauseNotices,
  syncNotices,
  visibleIssueIds,
  type IssueNoticeData,
} from './issueFreshness';

const issue = (code: string, itemIds: string[], severity: 'BLOCK' | 'WARNING' = 'WARNING', details?: PlacementIssue['details']) =>
  ({ code, severity, itemIds, message: code, details }) as PlacementIssue;
const ctx = (over: Partial<{ loadSeq: number; baselineSeq: number; dragging: boolean }> = {}) => ({
  loadSeq: 1,
  baselineSeq: 0,
  dragging: false,
  ...over,
});
const T0 = 1_000_000;
/** The state after the quiet first validation of a loaded design. */
const loaded = (issues: PlacementIssue[] = []): IssueNoticeData => syncNotices(emptyNotices(), issues, ctx(), T0);

const overlap = issue('ITEM_OVERLAP', ['a', 'b']);
const swing = issue('DOOR_SWING', ['c'], 'BLOCK');

describe('issueNoticeKey', () => {
  it('distinguishes CHAIR_UNDER_TABLE (details.kind) from a plain ITEM_OVERLAP', () => {
    expect(issueNoticeKey(issue('ITEM_OVERLAP', ['a', 'b'], 'WARNING', { kind: 'chair-under-table' }))).not.toBe(
      issueNoticeKey(overlap),
    );
  });
  it('two run issues with no item ids but different runs do not collide', () => {
    expect(issueNoticeKey(issue('RUN_GAP', [], 'WARNING', { runId: 'r1' }))).not.toBe(
      issueNoticeKey(issue('RUN_GAP', [], 'WARNING', { runId: 'r2' })),
    );
  });
  it('leaves severity out and sorts item ids', () => {
    expect(issueNoticeKey(issue('X', ['b', 'a'], 'BLOCK'))).toBe(issueNoticeKey(issue('X', ['a', 'b'], 'WARNING')));
  });
});

describe('syncNotices', () => {
  it('the first validation after load is a quiet baseline', () => {
    const s = loaded([overlap, swing]);
    expect(s.fresh).toEqual({});
    expect(s.announcement).toBeNull();
  });

  it('a new key is fresh for 8 s and announced once', () => {
    const s = syncNotices(loaded(), [overlap], ctx(), T0 + 10);
    expect(s.fresh).toEqual({ [issueNoticeKey(overlap)]: T0 + 10 + ISSUE_NOTICE_MS });
    expect(s.announcement?.issues).toEqual([overlap]);
    // The same issues again change nothing (the same object comes back).
    const again = syncNotices(s, [overlap], ctx(), T0 + 5000);
    expect(again).toBe(s);
  });

  it('a persisting key is not refreshed while others arrive', () => {
    const s1 = syncNotices(loaded(), [overlap], ctx(), T0);
    const s2 = syncNotices(s1, [overlap, swing], ctx(), T0 + 3000);
    expect(s2.fresh[issueNoticeKey(overlap)]).toBe(T0 + ISSUE_NOTICE_MS);
    expect(s2.fresh[issueNoticeKey(swing)]).toBe(T0 + 3000 + ISSUE_NOTICE_MS);
    expect(s2.announcement?.issues).toEqual([swing]);
    expect(s2.announcement!.seq).toBe(s1.announcement!.seq + 1);
  });

  it('a key that disappears and comes back is new', () => {
    const s1 = syncNotices(loaded(), [overlap], ctx(), T0);
    const s2 = syncNotices(s1, [], ctx(), T0 + 1000);
    expect(s2.fresh).toEqual({});
    const s3 = syncNotices(s2, [overlap], ctx(), T0 + 2000);
    expect(Object.keys(s3.fresh)).toEqual([issueNoticeKey(overlap)]);
    expect(s3.fresh[issueNoticeKey(overlap)]).toBe(T0 + 2000 + ISSUE_NOTICE_MS);
  });

  it('a severity change re-tones the issue without making it fresh', () => {
    const s1 = loaded([issue('DOOR_SWING', ['c'], 'WARNING')]);
    const s2 = syncNotices(s1, [swing], ctx(), T0 + 100);
    expect(s2).toBe(s1);
  });

  it('a changed baselineSeq (save, room relevel) adds nothing but drops what disappeared', () => {
    const s1 = syncNotices(loaded(), [overlap], ctx(), T0);
    const s2 = syncNotices(s1, [swing], ctx({ baselineSeq: 1 }), T0 + 100);
    expect(s2.fresh).toEqual({});
    expect(s2.known).toEqual([issueNoticeKey(swing)]);
    // A still-present fresh key survives the baseline.
    const s3 = syncNotices(s1, [overlap, swing], ctx({ baselineSeq: 1 }), T0 + 100);
    expect(Object.keys(s3.fresh)).toEqual([issueNoticeKey(overlap)]);
  });

  it('a changed loadSeq clears everything and is quiet', () => {
    const s1 = syncNotices(loaded(), [overlap], ctx(), T0);
    const s2 = syncNotices(s1, [overlap, swing], ctx({ loadSeq: 2 }), T0 + 100);
    expect(s2.fresh).toEqual({});
    expect(s2.known).toEqual([issueNoticeKey(overlap), issueNoticeKey(swing)]);
  });

  it('ignores validations while dragging; the settled one is diffed against the pre-drag set', () => {
    const s1 = loaded([overlap]);
    const mid = syncNotices(s1, [swing], ctx({ dragging: true }), T0 + 100);
    expect(mid).toBe(s1);
    const end = syncNotices(mid, [overlap, swing], ctx(), T0 + 200);
    expect(Object.keys(end.fresh)).toEqual([issueNoticeKey(swing)]);
  });
});

describe('review fixes', () => {
  it('a baseline bump mid-drag does not swallow the issue the drop creates', () => {
    const base = loaded();
    const dragged = syncNotices(base, [], ctx({ dragging: true, baselineSeq: 1 }), T0 + 10);
    expect(dragged.known).toEqual(base.known);
    expect(dragged.baselineSeq).toBe(1);
    const settled = syncNotices(dragged, [overlap], ctx({ baselineSeq: 1 }), T0 + 20);
    expect(settled.fresh).toEqual({ [issueNoticeKey(overlap)]: T0 + 20 + ISSUE_NOTICE_MS });
  });

  it('a timer firing a few ms early still expires the key', () => {
    const s = syncNotices(loaded(), [overlap], ctx(), T0);
    expect(expireNotices(s, T0 + ISSUE_NOTICE_MS - 5).fresh).toEqual({});
    expect(expireNotices(s, T0 + ISSUE_NOTICE_MS - 6)).toBe(s);
  });
});

describe('timers', () => {
  const fresh = () => syncNotices(loaded(), [overlap], ctx(), T0);

  it('expires after 8 s through a 300 ms fade, with one deadline at a time', () => {
    const s = fresh();
    expect(nextNoticeDeadline(s)).toBe(T0 + ISSUE_NOTICE_MS);
    expect(expireNotices(s, T0 + ISSUE_NOTICE_MS - 6)).toBe(s);
    const fading = expireNotices(s, T0 + ISSUE_NOTICE_MS);
    expect(fading.fresh).toEqual({});
    expect(fading.leaving).toEqual({ [issueNoticeKey(overlap)]: T0 + ISSUE_NOTICE_MS + ISSUE_LEAVE_MS });
    expect(nextNoticeDeadline(fading)).toBe(T0 + ISSUE_NOTICE_MS + ISSUE_LEAVE_MS);
    const gone = expireNotices(fading, T0 + ISSUE_NOTICE_MS + ISSUE_LEAVE_MS);
    expect(gone.leaving).toEqual({});
    expect(nextNoticeDeadline(gone)).toBeNull();
  });

  it('a pause spanning an expiry then leaving gives the full 8 s', () => {
    const paused = pauseNotices(fresh(), true, T0 + 5000);
    expect(nextNoticeDeadline(paused)).toBeNull();
    // Past the original expiry, nothing goes while paused.
    expect(expireNotices(paused, T0 + 20_000).fresh).toEqual(paused.fresh);
    const resumed = pauseNotices(paused, false, T0 + 20_000);
    expect(resumed.fresh[issueNoticeKey(overlap)]).toBe(T0 + 20_000 + ISSUE_NOTICE_MS);
    expect(expireNotices(resumed, T0 + 20_000 + ISSUE_NOTICE_MS - 6).fresh).toEqual(resumed.fresh);
    expect(expireNotices(resumed, T0 + 20_000 + ISSUE_NOTICE_MS).fresh).toEqual({});
  });
});

describe('visibleIssueIds', () => {
  const issues = [overlap, swing, issue('WALKWAY_CLEARANCE', [])];
  const view = { panelOpen: false, hoveredId: null, selectedId: null, readOnly: false };
  const ids = (r: { blocked: Set<string>; warned: Set<string> }) => ({ blocked: [...r.blocked], warned: [...r.warned] });

  it('shows nothing once nothing is fresh', () => {
    expect(ids(visibleIssueIds(issues, {}, view))).toEqual({ blocked: [], warned: [] });
  });
  it('shows a fresh issue\'s items', () => {
    expect(ids(visibleIssueIds(issues, { [issueNoticeKey(swing)]: 1 }, view))).toEqual({ blocked: ['c'], warned: [] });
  });
  it('shows every issue while the panel is open', () => {
    expect(ids(visibleIssueIds(issues, {}, { ...view, panelOpen: true }))).toEqual({ blocked: ['c'], warned: ['a', 'b'] });
  });
  it('shows the hovered or the selected item only', () => {
    expect(ids(visibleIssueIds(issues, {}, { ...view, hoveredId: 'a' }))).toEqual({ blocked: [], warned: ['a'] });
    expect(ids(visibleIssueIds(issues, {}, { ...view, selectedId: 'c' }))).toEqual({ blocked: ['c'], warned: [] });
  });
  it('returns empty sets in read-only views', () => {
    expect(
      ids(visibleIssueIds(issues, { [issueNoticeKey(swing)]: 1 }, { ...view, panelOpen: true, selectedId: 'c', readOnly: true })),
    ).toEqual({ blocked: [], warned: [] });
  });
});

describe('issueEntries', () => {
  const room = {
    ceilingHeight: 2,
    openings: [
      { id: 'd1', type: 'DOOR', wallIndex: 0, sillHeight: 0, height: 2.1 },
      { id: 'w1', type: 'WINDOW', wallIndex: 2, sillHeight: 0.9, height: 1.4 },
      { id: 'ok', type: 'WINDOW', wallIndex: 1, sillHeight: 0.5, height: 1 },
    ],
  } as unknown as RoomDocument;

  it('lists one OPENING_ABOVE_CEILING entry per opening, and the counts match the entries', () => {
    const entries = issueEntries([swing, issue('OPENING_ABOVE_CEILING', []), overlap], room);
    expect(entries.map((entry) => entry.opening?.id ?? entry.issue.code)).toEqual(['DOOR_SWING', 'd1', 'w1', 'ITEM_OVERLAP']);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(4);
    expect(entryCounts(entries)).toEqual({ blocks: 1, warnings: 3 });
  });
});

describe('editor.store integration (loadSeq / issueBaselineSeq)', () => {
  const product = {
    id: 'p', slug: 'p', name: 'Koltuk', price: 0, currency: 'TRY', width: 1, depth: 1, height: 1, anchorType: 'FLOOR',
    fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' },
    variants: [], asset: null, assetVersions: [],
  } as unknown as EditorProduct;
  const item = (id: string, x: number): PlacedItem => ({
    id, productId: 'p', assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL',
    position: { x, y: 0, z: 2 }, rotationY: 0,
  });
  const room: RoomDocument = {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4),
    ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  } as RoomDocument;
  const keysNow = () => (useEditorStore.getState().validation?.issues ?? []).map(issueNoticeKey);
  const sync = (s: IssueNoticeData, now = T0) => {
    const e = useEditorStore.getState();
    return syncNotices(s, e.validation?.issues ?? [], { loadSeq: e.loadSeq, baselineSeq: e.issueBaselineSeq, dragging: e.dragging }, now);
  };
  const setup = () => {
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, room, products: [product],
      scene: { ...emptyScene('r'), items: [item('a', 1.5), item('b', 1.6)] },
    });
    return sync(emptyNotices());
  };

  it('load bumps loadSeq: an opened design with issues is quiet', () => {
    const before = useEditorStore.getState().loadSeq;
    const s = setup();
    expect(useEditorStore.getState().loadSeq).toBe(before + 1);
    expect(keysNow().length).toBeGreaterThan(0);
    expect(s.fresh).toEqual({});
  });

  it('an edit that adds an issue is fresh; markSaved and setRoom revalidations are baselines', () => {
    let s = setup();
    useEditorStore.getState().moveItem('b', { x: 4, y: 0, z: 2 });
    s = sync(s);
    useEditorStore.getState().moveItem('b', { x: 1.6, y: 0, z: 2 });
    s = sync(s, T0 + 10);
    expect(Object.keys(s.fresh)).toEqual(keysNow().filter((key) => key.startsWith('ITEM_OVERLAP')));
    // markSaved: whatever its revalidation adds pops nothing (`known: []` stands in for keys it would add).
    const seq = useEditorStore.getState().issueBaselineSeq;
    useEditorStore.getState().markSaved(2);
    expect(useEditorStore.getState().issueBaselineSeq).toBe(seq + 1);
    const afterSave = sync({ ...s, fresh: {}, known: [] }, T0 + 20);
    expect(afterSave.fresh).toEqual({});
    // setRoom (a relevel) likewise.
    useEditorStore.getState().setRoom({ ...room, ceilingHeight: 0.8 });
    expect(useEditorStore.getState().issueBaselineSeq).toBe(seq + 2);
    const afterRoom = sync({ ...afterSave, known: [] }, T0 + 30);
    expect(afterRoom.fresh).toEqual({});
  });

  it('drag end and cancelDrag diff against the pre-drag set', () => {
    let s = setup();
    useEditorStore.getState().moveItem('b', { x: 4, y: 0, z: 2 });
    s = sync(s);
    expect(s.fresh).toEqual({});
    const preDrag = s;
    useEditorStore.getState().select('b');
    useEditorStore.getState().setDragging(true, 1);
    useEditorStore.getState().moveItem('b', { x: 1.6, y: 0, z: 2 });
    s = sync(s, T0 + 5);
    expect(s).toBe(preDrag);
    useEditorStore.getState().setDragging(false, 1);
    s = sync(s, T0 + 10);
    expect(Object.keys(s.fresh).some((key) => key.startsWith('ITEM_OVERLAP'))).toBe(true);

    // cancelDrag: back to the pre-drag scene; the overlap the drag made never pops.
    let c = setup();
    useEditorStore.getState().moveItem('b', { x: 4, y: 0, z: 2 });
    c = sync(c);
    useEditorStore.getState().setDragging(true, 2);
    useEditorStore.getState().moveItem('b', { x: 1.6, y: 0, z: 2 });
    c = sync(c, T0 + 5);
    useEditorStore.getState().cancelDrag();
    c = sync(c, T0 + 10);
    expect(c.fresh).toEqual({});
    expect(c.known).toEqual(keysNow());
  });
});
