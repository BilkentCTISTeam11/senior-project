import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { ActionSheet, ConfirmDialog } from '../rooms/RoomDialogs';
import { colors, spacing, typography } from '../theme';
import { announce } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { Button, Card, toast } from '../ui';
import { deleteStair, homeKey, stairWriteError, type HomeDetail } from './homeCapture.api';
import { canAddStair, showStairCard, stairRows, type StairRow } from './homeStairList';
import { StairEditor } from './StairEditor';

/**
 * P3-6c c2a (C2 + R8): the "Merdivenler" card under the plan: one row per STAIR connection, "Merdiven ekle" (disabled
 * with a reason when fewer than two levels have placed rooms), a row's actions (Düzenle, Sil with a confirm), and the editor.
 */
export function HomeStairsCard({ home }: { home: HomeDetail }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<{ connectionId: string | null } | null>(null);
  const [actions, setActions] = useState<StairRow | null>(null);
  const [deleting, setDeleting] = useState<StairRow | null>(null);
  if (!showStairCard(home)) return null;
  const rows = stairRows(home);
  const addable = canAddStair(home);
  const unknown = t('homes.stairs.unknownSpace');
  const title = (row: StairRow) => t('homes.stairs.row', { lower: row.lowerName ?? unknown, upper: row.upperName ?? unknown });
  const detail = (row: StairRow) => row.hasParams && row.type
    ? [t(`homes.stairs.types.${row.type}`), t('homes.stairs.summary', { count: row.riserCount ?? 0, width: row.widthCm ?? 0 }), row.warnings > 0 ? t('homes.stairs.warnings', { count: row.warnings }) : null, row.seeded ? t('homes.stairs.estimated') : null].filter(Boolean).join(' · ')
    : t('homes.stairs.noParams');

  async function confirmDelete(row: StairRow) {
    try {
      await deleteStair(home.id, row.id);
      announce(t('homes.stairs.deleted'));
    } catch (reason) {
      if (stairWriteError(reason).kind === 'gone') { toast.show(t('homes.stairs.gone')); void queryClient.invalidateQueries({ queryKey: homeKey(home.id) }); }
      else toast.show(t('common.error'));
    } finally { setDeleting(null); }
  }

  return <>
    <Card testID="home-stairs-card" style={{ gap: spacing[3] }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold }}>{t('homes.stairs.title')}</Text>
      {rows.length === 0 && <Text testID="home-stairs-empty" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[500] }}>{t('homes.stairs.none')}</Text>}
      {rows.map((row) => <View key={row.id} testID={`home-stair-${row.id}`} style={{ gap: spacing[2] }}>
        <Pressable testID={`home-stair-row-${row.id}`} accessibilityRole="button" accessibilityLabel={`${title(row)}, ${detail(row)}`}
          accessibilityHint={t('homes.stairs.rowActions', { name: title(row) })} onPress={() => setActions(row)} style={{ minHeight: 44, justifyContent: 'center', gap: spacing[1] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{title(row)}</Text>
          <Text testID={`home-stair-detail-${row.id}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[500] }}>{detail(row)}</Text>
        </Pressable>
        {!row.hasParams && <Button testID={`home-stair-enter-${row.id}`} size="sm" variant="secondary" onPress={() => setEditing({ connectionId: row.id })}>{t('homes.stairs.enterParams')}</Button>}
      </View>)}
      <Button testID="home-stairs-add" block variant="secondary" disabled={!addable} onPress={() => setEditing({ connectionId: null })}>{t('homes.stairs.add')}</Button>
      {!addable && <Text testID="home-stairs-add-reason" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('homes.stairs.addDisabled')}</Text>}
    </Card>
    {actions && <ActionSheet title={title(actions)} onClose={() => setActions(null)} actions={[
      { label: t('homes.stairs.edit'), onPress: () => setEditing({ connectionId: actions.id }) },
      { label: t('homes.stairs.delete'), destructive: true, onPress: () => setDeleting(actions) },
    ]} />}
    {deleting && <ConfirmDialog title={t('homes.stairs.deleteConfirm')} onConfirm={() => confirmDelete(deleting)} onClose={() => setDeleting(null)} />}
    {editing && <StairEditor key={editing.connectionId ?? 'new'} home={home} connectionId={editing.connectionId} onClose={() => setEditing(null)} />}
  </>;
}
