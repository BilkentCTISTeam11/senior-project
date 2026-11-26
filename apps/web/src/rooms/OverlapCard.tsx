import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nestedPairs } from '@keyif/scene-engine';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { homeKey, isMergeRouteMissing, mergeSpace, previewMerge, refetchHome, type HomeDetail } from './homes.api';
import { MergeDialog } from './MergeDialog';
import { mergeDoneText, mergeLines, mergePlan, mergeRefusalText, stairsOfRemoved, type MergePlan, type MergeSummary } from './mergeNesting';
import { useDeleteRoom } from './rooms.api';

const key = (homeId: string) => `homes.overlapDismissed.${homeId}`;
const pairKey = (p: { aId: string; bId: string }) => `${p.aId}|${p.bId}`;

/** The pair keys dismissed on this device for this home; an unreadable or missing store is "none". */
export function readDismissed(homeId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(key(homeId));
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeDismissed(homeId: string, keys: Set<string>) {
  try {
    window.localStorage.setItem(key(homeId), JSON.stringify([...keys]));
  } catch {
    /* storage unavailable: the dismissal lasts until the page is left */
  }
}

/**
 * P3-6n: rooms scanned inside each other (the same place twice). One row per nested pair not dismissed. P3-4d S3: a NESTED pair (the small room
 * lies inside the large one) also offers "Tek oda yap" (the small room becomes a zone of the large one); the success sentence stays here after the
 * pair is gone. The web has no capability reader: the 404 of a server WITHOUT the merge route (`isMergeRouteMissing`) hides the action; the merge
 * service's own 404s are real (the home or a room changed): the home reloads and the action stays. The confirmation is of the dry run it lists: the
 * real merge carries the `updatedAt` the dry run was requested at, and a 409 HOME_CHANGED repeats the dry run on the reloaded home first.
 */
export function OverlapCard({ home }: { home: HomeDetail }) {
  const [dismissed, setDismissed] = useState(() => readDismissed(home.id));
  const [merged, setMerged] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [mergeSupported, setMergeSupported] = useState(true);
  const { t } = useTranslation();
  const pairs = useMemo(() => nestedPairs(home), [home]);
  const open = pairs.filter((p) => !dismissed.has(pairKey(p)) && !merged.has(pairKey(p)));
  if (open.length === 0 && !notice) return null;
  const dismiss = (k: string) => {
    const next = new Set(dismissed).add(k);
    setDismissed(next);
    writeDismissed(home.id, next);
  };
  return (
    <>
      {notice && (
        <div data-testid="home-merge-notice">
          <Alert tone="success" className="flex items-start justify-between gap-3">
            <span>{notice}</span>
            <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>{t('common.close')}</Button>
          </Alert>
        </div>
      )}
      {open.length > 0 && (
        <OverlapRows
          home={home}
          open={open}
          onDismiss={dismiss}
          mergeSupported={mergeSupported}
          onMergeUnsupported={() => setMergeSupported(false)}
          onMerged={(k, text) => { setMerged((prev) => new Set(prev).add(k)); setNotice(text); }}
        />
      )}
    </>
  );
}

type MergeDialogData =
  /** `baseUpdatedAt`: the home version the dry run was requested at (what the real merge is guarded by); `rechecked`: the dry run was repeated after a change. */
  | { kind: 'confirm'; pairKey: string; plan: MergePlan; summary: MergeSummary; baseUpdatedAt: string; rechecked: boolean }
  | { kind: 'refused'; text: string };

interface RowsProps {
  home: HomeDetail;
  open: { aId: string; bId: string; share: number }[];
  onDismiss: (key: string) => void;
  mergeSupported: boolean;
  onMergeUnsupported: () => void;
  onMerged: (pairKey: string, text: string) => void;
}

// The rows hold the delete mutation, so a home without nested rooms never touches the rooms API.
function OverlapRows({ home, open, onDismiss, mergeSupported, onMergeUnsupported, onMerged }: RowsProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const deleteRoom = useDeleteRoom();
  const [choosing, setChoosing] = useState<string | null>(null);
  const [error, setError] = useState(false);
  // P3-4d: `previewing` is the pair whose dry run is pending; `confirming` the real merge. `inFlight` guards a double tap before the render.
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [dialog, setDialog] = useState<MergeDialogData | null>(null);
  const [mergeError, setMergeError] = useState<'changed' | 'error' | null>(null);
  const inFlight = useRef(false);
  const mergeBusy = previewing !== null || confirming;
  const nameOf = useCallback((id: string) => {
    const s = home.spaces.find((x) => x.id === id);
    return s ? s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`)) : '';
  }, [home, t]);
  const remove = async (spaceId: string) => {
    const space = home.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    setError(false);
    try {
      await deleteRoom.mutateAsync(space.room.id);
      setChoosing(null);
    } catch {
      setError(true);
    }
  };

  /** A failed merge request: no route (hide the action), a changed home (reload), a refusal (its text, no confirm) or a plain error. */
  const mergeFailed = (e: unknown, plan: MergePlan) => {
    if (isApiError(e)) {
      if (isMergeRouteMissing(e)) {
        setDialog(null);
        onMergeUnsupported();
        return;
      }
      if (e.code === 'HOME_CHANGED' || e.code === 'ROOM_CHANGED' || e.statusCode === 404) {
        void queryClient.invalidateQueries({ queryKey: homeKey(home.id) });
        setDialog(null);
        setMergeError('changed');
        return;
      }
      if ([400, 409, 422].includes(e.statusCode) && e.code !== 'VALIDATION_FAILED') {
        setDialog({ kind: 'refused', text: mergeRefusalText(t, e.code, e.details, nameOf(plan.removedId)) });
        return;
      }
    }
    setDialog(null);
    setMergeError('error');
  };

  const startMerge = async (k: string, plan: MergePlan) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setMergeError(null);
    setPreviewing(k);
    const baseUpdatedAt = home.updatedAt; // the version this dry run is requested at: the real merge is guarded by it, not by a later one
    try {
      const res = await previewMerge(home.id, plan.removedId, plan.intoId);
      if (!res.merge) throw new Error('merge dry run without a summary');
      setDialog({ kind: 'confirm', pairKey: k, plan, summary: res.merge, baseUpdatedAt, rechecked: false });
    } catch (e) {
      mergeFailed(e, plan);
    } finally {
      inFlight.current = false;
      setPreviewing(null);
    }
  };

  /**
   * The home changed between the dry run and the confirmation (409 HOME_CHANGED): nothing was merged. Reload the home (the cache follows), repeat
   * the dry run against that version and show its summary in the same dialog, so the user confirms what will actually happen. The pair must still
   * be a nested pair; otherwise the dialog closes with "the home changed".
   */
  const recheck = async (k: string, plan: MergePlan) => {
    try {
      const fresh = await refetchHome(queryClient, home.id);
      const pair = nestedPairs(fresh).find((p) => pairKey(p) === k);
      const next = pair ? mergePlan(fresh, pair) : null;
      if (!next) {
        setDialog(null);
        setMergeError('changed');
        return;
      }
      const res = await previewMerge(home.id, next.removedId, next.intoId);
      if (!res.merge) throw new Error('merge dry run without a summary');
      setDialog({ kind: 'confirm', pairKey: k, plan: next, summary: res.merge, baseUpdatedAt: fresh.updatedAt, rechecked: true });
    } catch (e) {
      mergeFailed(e, plan);
    }
  };

  const confirmMerge = async () => {
    if (inFlight.current || dialog?.kind !== 'confirm') return;
    const { pairKey: k, plan, baseUpdatedAt } = dialog;
    inFlight.current = true;
    setConfirming(true);
    try {
      const res = await mergeSpace(queryClient, home.id, plan.removedId, plan.intoId, baseUpdatedAt);
      const names = { a: nameOf(plan.intoId), b: nameOf(plan.removedId) };
      const text = mergeDoneText(t, res.merge, res.replay === true, names, stairsOfRemoved(home, plan).lower);
      setDialog(null);
      onMerged(k, text);
    } catch (e) {
      if (isApiError(e) && e.code === 'HOME_CHANGED') await recheck(k, plan);
      else mergeFailed(e, plan);
    } finally {
      inFlight.current = false;
      setConfirming(false);
    }
  };

  return (
    <Card data-testid="home-overlap-card" className="space-y-3 p-3">
      {open.map((p) => {
        const k = pairKey(p);
        const plan = mergeSupported ? mergePlan(home, p) : null;
        return (
          <div key={k} data-testid="home-overlap-row" className="space-y-2">
            <p className="text-sm font-medium">{t('homes.overlap.pair', { a: nameOf(p.aId), b: nameOf(p.bId), share: Math.round(p.share * 100) })}</p>
            <p className="text-xs text-ink-500">{t('homes.overlap.hint')}</p>
            {plan && <p className="text-xs text-ink-700" data-testid="home-overlap-nested">{t(plan.kind === 'PARTIAL' ? 'homes.merge.partial' : 'homes.merge.nested', { a: nameOf(plan.intoId), b: nameOf(plan.removedId) })}</p>}
            {choosing === k ? (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('homes.overlap.which')}>
                <span className="text-xs text-ink-700">{t('homes.overlap.which')}</span>
                {[p.aId, p.bId].map((id) => (
                  <Button key={id} size="sm" variant="danger" disabled={deleteRoom.isPending} onClick={() => void remove(id)}>{t('homes.overlap.deleteNamed', { name: nameOf(id) })}</Button>
                ))}
                <Button size="sm" variant="secondary" onClick={() => setChoosing(null)}>{t('common.cancel')}</Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {plan && <Button size="sm" variant="primary" data-testid="home-overlap-merge" loading={previewing === k} disabled={mergeBusy} onClick={() => void startMerge(k, plan)}>{t('homes.merge.action')}</Button>}
                <Button size="sm" variant="secondary" onClick={() => { setError(false); setChoosing(k); }}>{t('homes.overlap.deleteOne')}</Button>
                <Button size="sm" variant="ghost" onClick={() => { setChoosing(null); onDismiss(k); }}>{t('homes.overlap.keep')}</Button>
              </div>
            )}
          </div>
        );
      })}
      {error && <Alert tone="danger">{t('common.error')}</Alert>}
      {mergeError && <Alert tone="danger">{mergeError === 'changed' ? t('homes.merge.changed') : t('common.error')}</Alert>}
      {dialog?.kind === 'confirm' && (
        <MergeDialog
          lines={mergeLines(t, dialog.summary, { a: nameOf(dialog.plan.intoId), b: nameOf(dialog.plan.removedId) }, stairsOfRemoved(home, dialog.plan), i18n.resolvedLanguage ?? 'tr')}
          notice={dialog.rechecked ? t('homes.merge.rechecked') : undefined}
          busy={confirming}
          onConfirm={() => void confirmMerge()}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'refused' && <MergeDialog refusal={dialog.text} busy={false} onConfirm={() => undefined} onClose={() => setDialog(null)} />}
    </Card>
  );
}
