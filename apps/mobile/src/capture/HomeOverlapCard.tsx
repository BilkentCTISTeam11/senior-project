import AsyncStorage from '@react-native-async-storage/async-storage';
import { nestedPairs, type HomePlanInput } from '@keyif/scene-engine';
import { ApiError } from '@keyif/api-client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { HOME_MERGE_CAPABILITY, useServerCapability } from '../api/serverCapabilities';
import { queryClient } from '../api/queryClient';
import { deleteRoom } from '../rooms/rooms.api';
import { ActionSheet, ConfirmDialog } from '../rooms/RoomDialogs';
import { colors, spacing, typography } from '../theme';
import { announce } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { Button, Card, toast } from '../ui';
import { fetchHome, homeKey, mergeHomeSpace, previewMergeHomeSpace, type HomeDetail, type MergeSummary } from './homeCapture.api';
import { HomeMergeDialog } from './HomeMergeDialog';
import { mergeDoneText, mergeLines, mergePlan, mergeRefusalText, stairsOfRemoved, type MergePlan } from './mergeNesting';

/** Per device and per home: the dismissed pairs (`aId|bId`) as a JSON array. */
export const overlapDismissedKey = (homeId: string) => `homes.overlapDismissed.${homeId}`;

async function readDismissed(homeId: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(overlapDismissedKey(homeId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
  } catch { return []; }
}

type MergeDialogData =
  // `baseUpdatedAt`: the home version the dry run was asked against; the irreversible merge is guarded by THIS value, never by the live prop.
  | { kind: 'confirm'; pairKey: string; plan: MergePlan; summary: MergeSummary; baseUpdatedAt: string; refreshed?: boolean }
  | { kind: 'refused'; text: string };

/**
 * P3-6n: rooms scanned inside each other (the same place scanned twice). One card per pair above the level list: "{A} ve {B} %{share}
 * üst üste", "Birini sil" (pick one room, confirm, delete it) and "Yine de bırak" (dismissed for this device, home and pair).
 * P3-4d S3: a NESTED pair (the small room lies inside the large one) also offers "Tek oda yap": a dry run, a confirmation from its summary, then
 * the merge; the success sentence stays on the screen after the pair is gone.
 */
export function HomeOverlapCard({ home }: { home: HomeDetail }) {
  const { t, i18n } = useTranslation();
  // P3-4d: "Tek oda yap" is offered only when the server carries the merge route (GET /health `home-merge@1`).
  const mergeSupported = useServerCapability(HOME_MERGE_CAPABILITY);
  const pairs = useMemo(() => nestedPairs(home as unknown as HomePlanInput), [home]);
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ roomId: string; name: string } | null>(null);
  // P3-4d: `previewing` is the pair whose dry run is pending; `confirming` the real merge; `inFlight` guards a double tap before the render.
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [dialog, setDialog] = useState<MergeDialogData | null>(null);
  const [merged, setMerged] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [mergeError, setMergeError] = useState<'changed' | 'error' | null>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    let live = true;
    void readDismissed(home.id).then((d) => { if (live) setDismissed(d); });
    return () => { live = false; };
  }, [home.id]);
  if (dismissed === null) return null;
  const visible = pairs.filter((p) => !dismissed.includes(`${p.aId}|${p.bId}`) && !merged.includes(`${p.aId}|${p.bId}`));
  if (visible.length === 0 && !deleting && !notice) return null;
  const space = (id: string) => home.spaces.find((s) => s.id === id);
  const nameOf = (id: string) => space(id)?.room.name ?? id;
  const mergeBusy = previewing !== null || confirming;

  function dismiss(key: string) {
    const next = [...(dismissed ?? []), key];
    setDismissed(next);
    void AsyncStorage.setItem(overlapDismissedKey(home.id), JSON.stringify(next)).catch(() => undefined);
  }
  async function remove(target: { roomId: string; name: string }) {
    try {
      await deleteRoom(target.roomId);
      announce(t('homes.overlap.deleted', { name: target.name }));
    } catch { toast.show(t('common.error')); }
    finally {
      setDeleting(null);
      void queryClient.invalidateQueries({ queryKey: homeKey(home.id) });
    }
  }


  /** A failed merge request: a changed home (reload), a refusal (its text, no confirm) or a plain error. */
  function mergeFailed(error: unknown, plan: MergePlan) {
    if (error instanceof ApiError) {
      if (error.code === 'HOME_CHANGED' || error.code === 'ROOM_CHANGED' || error.statusCode === 404) {
        void queryClient.invalidateQueries({ queryKey: homeKey(home.id) });
        setDialog(null);
        setMergeError('changed');
        return;
      }
      if ([400, 409, 422].includes(error.statusCode) && error.code !== 'VALIDATION_FAILED') {
        setDialog({ kind: 'refused', text: mergeRefusalText(t, error.code, error.details, nameOf(plan.removedId)) });
        return;
      }
    }
    setDialog(null);
    setMergeError('error');
  }
  async function startMerge(key: string, plan: MergePlan) {
    if (inFlight.current) return;
    inFlight.current = true;
    setMergeError(null);
    setPreviewing(key);
    // Read before the await: the version can only be older than (never newer than) what the server answered the dry run from.
    const baseUpdatedAt = home.updatedAt;
    try {
      const result = await previewMergeHomeSpace(home.id, plan.removedId, plan.intoId);
      if (!result.merge) throw new Error('merge dry run without a summary');
      setDialog({ kind: 'confirm', pairKey: key, plan, summary: result.merge, baseUpdatedAt });
    } catch (error) { mergeFailed(error, plan); }
    finally { inFlight.current = false; setPreviewing(null); }
  }
  async function confirmMerge() {
    if (inFlight.current || dialog?.kind !== 'confirm') return;
    const { pairKey, plan, baseUpdatedAt } = dialog;
    inFlight.current = true;
    setConfirming(true);
    try {
      const result = await mergeHomeSpace(home.id, plan.removedId, plan.intoId, baseUpdatedAt);
      const text = mergeDoneText(t, result.merge, result.replay === true, { a: nameOf(plan.intoId), b: nameOf(plan.removedId) }, stairsOfRemoved(home, plan).lower);
      setDialog(null);
      setMerged((prev) => [...prev, pairKey]);
      setNotice(text);
      announce(text);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'HOME_CHANGED') await redoPreview(pairKey, plan);
      else mergeFailed(error, plan);
    }
    finally { inFlight.current = false; setConfirming(false); }
  }
  /**
   * 409 HOME_CHANGED at the tap: the home moved on after the dry run, so the list the user confirmed is no longer what the merge would do.
   * The fresh home is read, the dry run is repeated against its version and the NEW summary is shown (with a line saying so); nothing is merged
   * until the user confirms again. A pair that is no longer nested, a refusal or a failed read ends in the usual messages.
   */
  async function redoPreview(pairKey: string, plan: MergePlan) {
    let fresh: HomeDetail;
    try {
      fresh = await fetchHome(home.id);
    } catch {
      // The fresh home cannot be read: the old behaviour (reload, "the home changed").
      void queryClient.invalidateQueries({ queryKey: homeKey(home.id) });
      setDialog(null);
      setMergeError('changed');
      return;
    }
    queryClient.setQueryData(homeKey(home.id), fresh);
    const pair = nestedPairs(fresh as unknown as HomePlanInput).find((p) => `${p.aId}|${p.bId}` === pairKey);
    const freshPlan = pair ? mergePlan(fresh, pair) : null;
    if (!freshPlan || freshPlan.removedId !== plan.removedId || freshPlan.intoId !== plan.intoId) {
      setDialog(null);
      setMergeError('changed');
      return;
    }
    try {
      const result = await previewMergeHomeSpace(fresh.id, plan.removedId, plan.intoId);
      if (!result.merge) throw new Error('merge dry run without a summary');
      setDialog({ kind: 'confirm', pairKey, plan, summary: result.merge, baseUpdatedAt: fresh.updatedAt, refreshed: true });
    } catch (error) { mergeFailed(error, plan); }
  }

  const choosingPair = choosing ? pairs.find((p) => `${p.aId}|${p.bId}` === choosing) : undefined;
  const choice = (id: string) => {
    const s = space(id);
    return { label: s?.room.name ?? id, destructive: true, onPress: () => { if (s) setDeleting({ roomId: s.room.id, name: s.room.name }); } };
  };
  return <>
    {notice && <Card testID="home-merge-notice">
      <View style={{ gap: spacing[3] }}>
        <Text accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{notice}</Text>
        <Button testID="home-merge-notice-close" size="sm" variant="ghost" onPress={() => setNotice(null)}>{t('common.close')}</Button>
      </View>
    </Card>}
    {visible.map((p) => {
      const key = `${p.aId}|${p.bId}`;
      const a = space(p.aId)?.room.name ?? p.aId;
      const b = space(p.bId)?.room.name ?? p.bId;
      const plan = mergeSupported ? mergePlan(home, p) : null;
      return <Card key={key} testID={`home-overlap-${key}`}>
        <View style={{ gap: spacing[3] }}>
          <Text testID={`home-overlap-text-${key}`} accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>
            {t('homes.overlap.text', { a, b, share: Math.min(100, Math.round(p.share * 100)) })}
          </Text>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[500] }}>{t('homes.overlap.hint')}</Text>
          {plan && <Text testID={`home-overlap-nested-${key}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t(plan.kind === 'PARTIAL' ? 'homes.merge.partial' : 'homes.merge.nested', { a: nameOf(plan.intoId), b: nameOf(plan.removedId) })}</Text>}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            {plan && <Button testID={`home-overlap-merge-${key}`} size="sm" loading={previewing === key} disabled={mergeBusy} onPress={() => void startMerge(key, plan)}>{t('homes.merge.action')}</Button>}
            <Button testID={`home-overlap-delete-${key}`} size="sm" variant="secondary" onPress={() => setChoosing(key)}>{t('homes.overlap.deleteOne')}</Button>
            <Button testID={`home-overlap-keep-${key}`} size="sm" variant="ghost" onPress={() => dismiss(key)}>{t('homes.overlap.keep')}</Button>
          </View>
        </View>
      </Card>;
    })}
    {mergeError && <Card><Text accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{mergeError === 'changed' ? t('homes.merge.changed') : t('common.error')}</Text></Card>}
    {dialog?.kind === 'confirm' && <HomeMergeDialog
      lines={mergeLines(t, dialog.summary, { a: nameOf(dialog.plan.intoId), b: nameOf(dialog.plan.removedId) }, stairsOfRemoved(home, dialog.plan), i18n.language)}
      notice={dialog.refreshed ? t('homes.merge.refreshed') : undefined}
      busy={confirming} onConfirm={() => void confirmMerge()} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'refused' && <HomeMergeDialog refusal={dialog.text} busy={false} onConfirm={() => undefined} onClose={() => setDialog(null)} />}
    {choosingPair && <ActionSheet title={t('homes.overlap.chooseTitle')} actions={[choice(choosingPair.aId), choice(choosingPair.bId)]} onClose={() => setChoosing(null)} />}
    {deleting && <ConfirmDialog title={t('homes.overlap.deleteConfirm', { name: deleting.name })} onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
  </>;
}
