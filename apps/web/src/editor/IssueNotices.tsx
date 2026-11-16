import { type PlacementIssue } from '@keyif/scene-engine';
import { type TFunction } from 'i18next';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { Fab } from './chrome/Fab';
import { useEditorStore } from './editor.store';
import {
  entryCounts,
  issueEntries,
  issueNoticeKey,
  nextNoticeDeadline,
  useIssueNoticeStore,
  visibleIssueIds,
} from './issueFreshness';
import { groupIssues, issueText } from './issues';
import { recessGuestIdsOf } from './recessSelectors';

/** Id of the issues panel (the status button's `aria-controls`). */
export const ISSUES_PANEL_ID = 'editor-issues-panel';

/**
 * Task 59: the one issue list every notice reads (pills, markers, badge, panel): `groupIssues` over all issues, so the
 * stacked recess-overlap BLOCKs of one host are one entry.
 */
export function useNoticeIssues(): PlacementIssue[] {
  const validation = useEditorStore((s) => s.validation);
  const items = useEditorStore((s) => s.scene?.items);
  return useMemo(
    () => groupIssues(validation?.issues ?? [], (id) => items?.find((item) => item.id === id)?.parentItemId),
    [validation, items],
  );
}

/** Keeps the freshness store in step with `validation` and runs its single expiry timeout. Mounted once by the shell. */
export function useIssueNoticeClock(): void {
  const issues = useNoticeIssues();
  const loadSeq = useEditorStore((s) => s.loadSeq);
  const baselineSeq = useEditorStore((s) => s.issueBaselineSeq);
  const dragging = useEditorStore((s) => s.dragging);
  const sync = useIssueNoticeStore((s) => s.sync);
  const expire = useIssueNoticeStore((s) => s.expire);
  useEffect(() => {
    sync(issues, { loadSeq, baselineSeq, dragging });
  }, [issues, loadSeq, baselineSeq, dragging, sync]);
  const deadline = useIssueNoticeStore(nextNoticeDeadline);
  useEffect(() => {
    if (deadline === null) return;
    const timeout = window.setTimeout(() => expire(), Math.max(0, deadline - Date.now() + 1));
    return () => window.clearTimeout(timeout);
  }, [deadline, expire]);
  // A new editor (another design, the share page) starts with nothing fresh.
  useEffect(() => () => useIssueNoticeStore.getState().reset(), []);
}

/** The marker sets for the 3D view and the 2D plan (see `visibleIssueIds`). */
export function useVisibleIssueIds(): { blocked: Set<string>; warned: Set<string> } {
  const issues = useNoticeIssues();
  const fresh = useIssueNoticeStore((s) => s.fresh);
  const readOnly = useEditorStore((s) => s.readOnly);
  // The panel only renders outside read-only and WALKTHROUGH, so only then does it drive the markers.
  const panelOpen = useEditorStore((s) => s.sheet === 'issues' && !s.readOnly && s.cameraMode !== 'WALKTHROUGH');
  const selectedId = useEditorStore((s) => s.selectedId);
  // Only a hover over an item with an issue matters: other hovers do not re-render the scene.
  const hoveredId = useEditorStore((s) =>
    s.hoveredItemId && s.validation?.issues.some((issue) => issue.itemIds.includes(s.hoveredItemId!))
      ? s.hoveredItemId
      : null,
  );
  return useMemo(
    () => visibleIssueIds(issues, fresh, { panelOpen, hoveredId, selectedId, readOnly }),
    [issues, fresh, panelOpen, hoveredId, selectedId, readOnly],
  );
}

/** The status button's accessible name: "2 hata, 1 uyarı" (a zero part is left out). */
export function issuesButtonLabel(t: TFunction, counts: { blocks: number; warnings: number }): string {
  return [
    counts.blocks > 0 ? t('editor.issuesPanel.errors', { count: counts.blocks }) : null,
    counts.warnings > 0 ? t('editor.issuesPanel.warnings', { count: counts.warnings }) : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Task 59 status button: red with any BLOCK, amber with warnings only, hidden with no issue, read-only or while
 * walking. The badge counts the panel's entries. A tap toggles the issues panel.
 */
export function IssuesStatusButton() {
  const { t } = useTranslation();
  const issues = useNoticeIssues();
  const room = useEditorStore((s) => s.room);
  const readOnly = useEditorStore((s) => s.readOnly);
  const walking = useEditorStore((s) => s.cameraMode === 'WALKTHROUGH');
  const open = useEditorStore((s) => s.sheet === 'issues');
  const openSheet = useEditorStore((s) => s.openSheet);
  const counts = useMemo(() => entryCounts(issueEntries(issues, room)), [issues, room]);
  const total = counts.blocks + counts.warnings;
  if (readOnly || walking || total === 0) return null;
  const danger = counts.blocks > 0;
  const Icon = danger ? CircleAlert : TriangleAlert;
  return (
    <Fab
      size="sm"
      label={issuesButtonLabel(t, counts)}
      data-testid="issues-button"
      data-tone={danger ? 'danger' : 'warning'}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? ISSUES_PANEL_ID : undefined}
      onClick={() => openSheet(open ? null : 'issues')}
      className={cn(
        'relative text-white',
        danger ? 'bg-danger-600 hover:bg-danger-600' : 'bg-warning-600 hover:bg-warning-600',
        'hover:brightness-110',
      )}
    >
      <Icon className="size-5" aria-hidden />
      <span
        aria-hidden
        data-testid="issues-badge"
        className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-ink-950 px-1 text-[11px] font-semibold leading-none text-ink-50"
      >
        {total > 9 ? '9+' : total}
      </span>
    </Fab>
  );
}

const MAX_PILLS = 2;

/**
 * Task 59 pills: only fresh issues (at most 2 BLOCK + 2 WARNING, BLOCK first, newest first); each fades out after
 * 8 s. Hover or focus anywhere in the stack pauses every pill and marker; leaving restarts the full 8 s. A tap opens the
 * issues panel at that entry. Rendered inside the notice column (itself `pointer-events-none`).
 */
export function IssuePills() {
  const { t } = useTranslation();
  const issues = useNoticeIssues();
  const fresh = useIssueNoticeStore((s) => s.fresh);
  const since = useIssueNoticeStore((s) => s.since);
  const leaving = useIssueNoticeStore((s) => s.leaving);
  const setPaused = useIssueNoticeStore((s) => s.setPaused);
  const focusEntry = useIssueNoticeStore((s) => s.focusEntry);
  const openSheet = useEditorStore((s) => s.openSheet);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const recessGuestIds = useMemo(() => recessGuestIdsOf(scene, products), [scene, products]);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const shown = useMemo(() => {
    const live = issues
      .map((issue) => ({ issue, key: issueNoticeKey(issue) }))
      .filter(({ key }) => key in fresh || key in leaving)
      .sort((a, b) => (since[b.key] ?? 0) - (since[a.key] ?? 0));
    return [
      ...live.filter(({ issue }) => issue.severity === 'BLOCK').slice(0, MAX_PILLS),
      ...live.filter(({ issue }) => issue.severity !== 'BLOCK').slice(0, MAX_PILLS),
    ];
  }, [issues, fresh, leaving, since]);
  // Pills that went away take their hover/focus with them (no leave/blur follows): the next ones start unpaused.
  if (shown.length === 0 && (hovered || focused)) {
    setHovered(false);
    setFocused(false);
  }
  const paused = hovered || focused;
  useEffect(() => {
    setPaused(paused);
  }, [paused, setPaused]);
  useEffect(() => () => setPaused(false), [setPaused]);
  if (shown.length === 0) return null;
  return (
    <div
      className="contents"
      data-testid="issue-pills"
      // Touch browsers emulate mouseenter on tap and never send mouseleave: only a real mouse pauses.
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setHovered(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setHovered(false);
      }}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      {shown.map(({ issue, key }) => {
        const gone = key in leaving && !(key in fresh);
        return (
          <button
            key={key}
            type="button"
            data-testid="issue-pill"
            data-severity={issue.severity}
            data-key={key}
            aria-hidden={gone || undefined}
            tabIndex={gone ? -1 : undefined}
            onClick={() => {
              setHovered(false);
              focusEntry(key);
              openSheet('issues');
            }}
            className={cn(
              // A 32 px pill with a 44 px hit area: the transparent ::after band reaches 6 px above and below.
              "pointer-events-auto relative min-h-8 max-w-full max-md:max-w-[calc(100%-3.75rem)] max-md:self-start rounded-full px-3 py-1 text-left text-xs font-medium text-white shadow after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] motion-safe:transition-opacity motion-safe:duration-300",
              issue.severity === 'BLOCK' ? 'bg-danger-600' : 'bg-warning-800',
              'focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-white',
              gone ? 'pointer-events-none opacity-0' : 'opacity-100 motion-safe:animate-toast-in',
            )}
          >
            {issueText(t, issue, recessGuestIds)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * One polite announcement per validation diff ("2 yeni sorun: A; B", at most two texts). The text is snapshotted the
 * first time a diff's `seq` renders, so a product name that resolves later never causes a second announcement; the
 * `seq` lets the region re-announce an identical message (it keys the node).
 */
export function useIssueAnnouncement(): { text: string; seq: number } {
  const { t } = useTranslation();
  const announcement = useIssueNoticeStore((s) => s.announcement);
  const readOnly = useEditorStore((s) => s.readOnly);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const [snapshot, setSnapshot] = useState<{ seq: number; text: string }>({ seq: 0, text: '' });
  if (announcement && announcement.seq !== snapshot.seq) {
    const guests = recessGuestIdsOf(scene, products);
    const list = announcement.issues
      .slice(0, 2)
      .map((issue) => issueText(t, issue, guests))
      .join('; ');
    setSnapshot({ seq: announcement.seq, text: t('editor.issuesPanel.announce', { count: announcement.issues.length, list }) });
  }
  if (!announcement || readOnly) return { text: '', seq: snapshot.seq };
  return snapshot;
}
