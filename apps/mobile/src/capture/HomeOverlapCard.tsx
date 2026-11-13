import AsyncStorage from '@react-native-async-storage/async-storage';
import { nestedPairs, type HomePlanInput } from '@keyif/scene-engine';
import { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { deleteRoom } from '../rooms/rooms.api';
import { ActionSheet, ConfirmDialog } from '../rooms/RoomDialogs';
import { colors, spacing, typography } from '../theme';
import { announce } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { Button, Card, toast } from '../ui';
import { homeKey, type HomeDetail } from './homeCapture.api';

/** Per device and per home: the dismissed pairs (`aId|bId`) as a JSON array. */
export const overlapDismissedKey = (homeId: string) => `homes.overlapDismissed.${homeId}`;

async function readDismissed(homeId: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(overlapDismissedKey(homeId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
  } catch { return []; }
}

/**
 * P3-6n: rooms scanned inside each other (the same place scanned twice). One card per pair above the level list: "{A} ve {B} %{share}
 * üst üste", "Birini sil" (pick one room, confirm, delete it) and "Yine de bırak" (dismissed for this device, home and pair).
 */
export function HomeOverlapCard({ home }: { home: HomeDetail }) {
  const { t } = useTranslation();
  const pairs = useMemo(() => nestedPairs(home as unknown as HomePlanInput), [home]);
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ roomId: string; name: string } | null>(null);
  useEffect(() => {
    let live = true;
    void readDismissed(home.id).then((d) => { if (live) setDismissed(d); });
    return () => { live = false; };
  }, [home.id]);
  if (dismissed === null) return null;
  const visible = pairs.filter((p) => !dismissed.includes(`${p.aId}|${p.bId}`));
  if (visible.length === 0 && !deleting) return null;
  const space = (id: string) => home.spaces.find((s) => s.id === id);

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

  const choosingPair = choosing ? pairs.find((p) => `${p.aId}|${p.bId}` === choosing) : undefined;
  const choice = (id: string) => {
    const s = space(id);
    return { label: s?.room.name ?? id, destructive: true, onPress: () => { if (s) setDeleting({ roomId: s.room.id, name: s.room.name }); } };
  };
  return <>
    {visible.map((p) => {
      const key = `${p.aId}|${p.bId}`;
      const a = space(p.aId)?.room.name ?? p.aId;
      const b = space(p.bId)?.room.name ?? p.bId;
      return <Card key={key} testID={`home-overlap-${key}`}>
        <View style={{ gap: spacing[3] }}>
          <Text testID={`home-overlap-text-${key}`} accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>
            {t('homes.overlap.text', { a, b, share: Math.min(100, Math.round(p.share * 100)) })}
          </Text>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[500] }}>{t('homes.overlap.hint')}</Text>
          <View style={{ flexDirection: 'row', gap: spacing[2] }}>
            <Button testID={`home-overlap-delete-${key}`} size="sm" variant="secondary" onPress={() => setChoosing(key)}>{t('homes.overlap.deleteOne')}</Button>
            <Button testID={`home-overlap-keep-${key}`} size="sm" variant="ghost" onPress={() => dismiss(key)}>{t('homes.overlap.keep')}</Button>
          </View>
        </View>
      </Card>;
    })}
    {choosingPair && <ActionSheet title={t('homes.overlap.chooseTitle')} actions={[choice(choosingPair.aId), choice(choosingPair.bId)]} onClose={() => setChoosing(null)} />}
    {deleting && <ConfirmDialog title={t('homes.overlap.deleteConfirm', { name: deleting.name })} onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
  </>;
}
