import { ApiError } from '@keyif/api-client';
import { useLocalSearchParams } from 'expo-router';
import { Pencil } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { homeKey, renameHome, renameHomeLevel, renameHomeRoom, useHome, type HomeSpaceView } from '../../capture/homeCapture.api';
import { doorLinkCount, levelsWithSpaces, polygonArea } from '../../capture/savedHomes';
import { SavedRoomOpenings } from '../../capture/SavedRoomOpenings';
import { queryClient } from '../../api/queryClient';
import { HomeFloorPlan } from '../../rooms/HomeFloorPlan';
import { usePlanScrollLock } from '../../rooms/planScrollLock';
import { openRoom } from '../../rooms/openRoom';
import { ActionSheet, NameDialog, type Action } from '../../rooms/RoomDialogs';
import { colors, spacing, typography } from '../../theme';
import { announce } from '../../ui/announce';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { AppBar, Button, Card, EmptyState, IconButton, Screen, Spinner, toast } from '../../ui';

type Dialog = { kind: 'home' } | { kind: 'level'; id: string; name: string } | { kind: 'room'; space: HomeSpaceView };

/** P3-2e E2: a saved home from `GET /homes/:id` alone (no capture ledger): floors, rooms, rename and the room actions. */
export default function HomeScreen() {
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const home = useHome(id);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [actions, setActions] = useState<HomeSpaceView | null>(null);
  const [openings, setOpenings] = useState<HomeSpaceView | null>(null);
  const data = home.data;
  const planScroll = usePlanScrollLock();

  /** A 409 (HOME_CHANGED) reloads the home and asks to try again; any other failure is a generic error. */
  async function guarded(work: () => Promise<void>) {
    try { await work(); setDialog(null); }
    catch (error) {
      if (error instanceof ApiError && error.statusCode === 409) {
        setDialog(null);
        await queryClient.invalidateQueries({ queryKey: homeKey(id) });
        toast.show(t('homes.changed'));
      } else toast.show(t('common.error'));
    }
  }
  function roomActions(space: HomeSpaceView): Action[] {
    return [
      { label: t('homes.openings'), onPress: () => setOpenings(space) },
      { label: t('homes.openInEditor'), onPress: () => { void openRoom({ id: space.room.id, name: space.room.name }).catch(() => toast.show(t('common.error'))); } },
      { label: t('rooms.rename'), onPress: () => setDialog({ kind: 'room', space }) },
    ];
  }

  const header = <AppBar back title={data?.name ?? ''} actions={data ? <IconButton accessibilityLabel={t('homes.renameHome')} icon={<Pencil size={20} color={colors.ink[700]} />} onPress={() => setDialog({ kind: 'home' })} /> : undefined} />;
  if (home.isError && !data) {
    return <Screen padded={false}>{header}<EmptyState title={t('common.error')} body={t('homes.loadError')} action={<Button onPress={() => { void home.refetch(); }}>{t('common.retry')}</Button>} /></Screen>;
  }
  if (!data) return <Screen padded={false}>{header}<Spinner /></Screen>;

  return <Screen padded={false}>
    {header}
    <ScrollView testID="home-scroll" scrollEnabled={planScroll.scrollEnabled} contentContainerStyle={{ padding: spacing.gutter, gap: spacing[5], paddingBottom: spacing[12] }}>
      <Text style={{ color: colors.ink[500] }}>{t('homes.summary', { rooms: data.spaces.length, floors: data.levels.length })}</Text>
      <Card testID="home-plan-card">
        <HomeFloorPlan home={data} onMultiTouch={planScroll.onMultiTouch} selectedSpaceId={actions?.id ?? null}
          onRoomPress={(spaceId) => { const space = data.spaces.find((s) => s.id === spaceId); if (space && !space.room.invalid) setActions(space); }} />
      </Card>
      {levelsWithSpaces(data, i18n.language).map(({ level, spaces }) => <View key={level.id} testID={`home-level-${level.id}`} style={{ gap: spacing[3] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold }}>{level.name}</Text>
          <IconButton accessibilityLabel={t('homes.renameFloorNamed', { name: level.name })} icon={<Pencil size={20} color={colors.ink[700]} />} onPress={() => setDialog({ kind: 'level', id: level.id, name: level.name })} />
        </View>
        {spaces.length === 0 && <Text style={{ color: colors.ink[500] }}>{t('homes.noRooms')}</Text>}
        {spaces.map((space) => {
          const room = space.room;
          const parts = [
            space.roomType ? t(`roomType.${space.roomType}`) : null,
            room.invalid ? null : t('homes.area', { area: polygonArea(room.floorPolygon).toFixed(1) }),
            room.invalid ? null : t('homes.doorLinks', { count: doorLinkCount(data.connections, space.id) }),
          ].filter(Boolean) as string[];
          return <Card key={space.id} testID={`home-room-${space.id}`}>
            {room.invalid
              ? <View accessible accessibilityLabel={`${room.name}, ${t('homes.invalidRoom')}`} style={{ minHeight: 44, justifyContent: 'center', gap: spacing[1] }}>
                <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{room.name}</Text>
                <Text style={{ color: colors.ink[500] }}>{t('homes.invalidRoom')}</Text>
              </View>
              : <Pressable accessibilityRole="button" accessibilityLabel={[room.name, ...parts].join(', ')} accessibilityHint={t('homes.roomActions', { name: room.name })} onPress={() => setActions(space)} style={{ minHeight: 44, justifyContent: 'center', gap: spacing[1] }}>
                <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{room.name}</Text>
                <Text style={{ color: colors.ink[500] }}>{parts.join(' · ')}</Text>
              </Pressable>}
          </Card>;
        })}
      </View>)}
    </ScrollView>
    {actions && <ActionSheet title={actions.room.name} actions={roomActions(actions)} onClose={() => setActions(null)} />}
    {dialog?.kind === 'home' && <NameDialog title={t('homes.renameHome')} initial={data.name} onClose={() => setDialog(null)}
      onSave={(name) => guarded(async () => { await renameHome(data.id, name, data.updatedAt); announce(t('homes.renamed', { name })); })} />}
    {dialog?.kind === 'level' && <NameDialog title={t('homes.renameFloor')} initial={dialog.name} onClose={() => setDialog(null)}
      onSave={(name) => guarded(async () => { await renameHomeLevel(data.id, dialog.id, name, data.updatedAt); announce(t('homes.renamed', { name })); })} />}
    {dialog?.kind === 'room' && <NameDialog title={t('rooms.rename')} initial={dialog.space.room.name} onClose={() => setDialog(null)}
      onSave={(name) => guarded(async () => { await renameHomeRoom(data.id, dialog.space.room.id, name); announce(t('homes.renamed', { name })); })} />}
    {openings && <SavedRoomOpenings homeId={data.id} roomId={openings.room.id} roomName={openings.room.name} spaceId={openings.id} onClose={() => setOpenings(null)} />}
  </Screen>;
}
