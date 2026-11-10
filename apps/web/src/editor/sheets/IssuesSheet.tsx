import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { ISSUES_PANEL_ID, useNoticeIssues } from '../IssueNotices';
import { issueEntries, type IssueEntry, useIssueNoticeStore } from '../issueFreshness';
import { issueText } from '../issues';
import { recessGuestIdsOf } from '../recessSelectors';
import { nameOf } from './DimensionsTab';
import { Sheet } from './Sheet';

/**
 * Task 59: the issues panel. Non-modal (the canvas stays live, Q4): "Hatalar" then "Uyarılar", derived from the live
 * issue list. An entry tap selects what it names and, in the views that can frame it (orbit, dollhouse, top-down),
 * focuses the camera; TOP_3D, ELEVATION and FLOOR_PLAN have no camera focus (`CameraRig` ignores it), so there it only
 * selects. Focus stays on the entry and the panel stays open.
 */
export function IssuesSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const issues = useNoticeIssues();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const target = useIssueNoticeStore((s) => s.target);
  const entries = useMemo(() => issueEntries(issues, room), [issues, room]);
  const recessGuestIds = useMemo(() => recessGuestIdsOf(scene, products), [scene, products]);
  const blocks = entries.filter((entry) => entry.issue.severity === 'BLOCK');
  const warnings = entries.filter((entry) => entry.issue.severity !== 'BLOCK');
  const list = useRef<HTMLDivElement>(null);

  // A pill tap scrolls its entry into view (the panel may already be open).
  useEffect(() => {
    if (!target) return;
    const entry = [...(list.current?.querySelectorAll<HTMLElement>('[data-testid="issue-entry"]') ?? [])].find(
      (node) => node.dataset.key === target.key || node.dataset.key?.startsWith(`${target.key}#`),
    );
    entry?.scrollIntoView?.({ block: 'nearest' });
  }, [target]);

  const labelOf = (entry: IssueEntry): string => {
    if (entry.opening)
      return t('editor.issuesPanel.openingLabel', {
        type: t(`editor.openingTypes.${entry.opening.type}`),
        n: entry.opening.wallIndex + 1,
      });
    if (entry.issue.itemIds.length === 0 || !scene) return t('editor.issuesPanel.designLabel');
    return entry.issue.itemIds
      .slice(0, 2)
      .map((id) => nameOf(scene, products, id))
      .join(' · ');
  };

  const activate = (entry: IssueEntry) => {
    const s = useEditorStore.getState();
    if (entry.opening) {
      s.selectShell({ kind: 'opening', id: entry.opening.id });
      return;
    }
    const id = entry.issue.itemIds[0];
    if (!id) return;
    s.select(id);
    if (s.cameraMode === 'ORBIT' || s.cameraMode === 'DOLLHOUSE' || s.cameraMode === 'TOP_DOWN') s.requestCamera('focus');
  };

  const section = (heading: string, rows: IssueEntry[]) =>
    rows.length > 0 && (
      <section className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold text-ink-700">{heading}</h3>
        <ul className="flex flex-col gap-1.5">
          {rows.map((entry) => {
            const block = entry.issue.severity === 'BLOCK';
            const Icon = block ? CircleAlert : TriangleAlert;
            const actionable = Boolean(entry.opening) || entry.issue.itemIds.length > 0;
            const body = (
              <>
                <Icon
                  className={cn('mt-0.5 size-5 shrink-0', block ? 'text-danger-600' : 'text-warning-700')}
                  aria-hidden
                />
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm font-semibold text-ink-950">{labelOf(entry)}</span>
                  <span className="text-sm text-ink-700">{issueText(t, entry.issue, recessGuestIds)}</span>
                </span>
              </>
            );
            const common = {
              'data-testid': 'issue-entry',
              'data-code': entry.issue.code,
              'data-key': entry.key,
              'data-severity': entry.issue.severity,
            };
            return (
              <li key={entry.key}>
                {actionable ? (
                  <button
                    type="button"
                    {...common}
                    onClick={() => activate(entry)}
                    className="flex min-h-11 w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-500"
                  >
                    {body}
                  </button>
                ) : (
                  <div {...common} className="flex min-h-11 items-start gap-3 rounded-xl px-3 py-2.5">
                    {body}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    );

  return (
    <Sheet id={ISSUES_PANEL_ID} title={t('editor.issuesPanel.title')} onClose={onClose} focusTitle>
      <div ref={list} className="flex flex-col gap-4" data-testid="issues-panel">
        {entries.length === 0 ? (
          <p className="py-2 text-sm text-ink-700">{t('editor.issuesPanel.empty')}</p>
        ) : (
          <>
            {section(t('editor.issuesPanel.errorsHeading', { count: blocks.length }), blocks)}
            {section(t('editor.issuesPanel.warningsHeading', { count: warnings.length }), warnings)}
          </>
        )}
      </div>
    </Sheet>
  );
}
