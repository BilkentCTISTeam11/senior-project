import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { Box, Pencil } from 'lucide-react-native';
import { homePlan, homeViewAngle, type HomePlanInput } from '@keyif/scene-engine';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, BackHandler, Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { renameHome, renameHomeLevel, useHome } from '../../capture/homeCapture.api';
import { hasHomeCaptureStore, isHomeCaptureAvailable } from '../../capture/homeCapture';
import { blockScanPending, useHomeCaptureStore } from '../../capture/homeCaptureStore';
import { doorLinkCount, dollhouseRoomCount, HOME_ROOMS_LIMIT, hasDollhouseRooms, levelsWithSpaces, polygonArea } from '../../capture/savedHomes';
import { HomeAreaTableCard } from '../../capture/HomeAreaTableCard';
import { HomeOverlapCard } from '../../capture/HomeOverlapCard';
import { HomeStairsCard } from '../../capture/HomeStairsCard';
import { HomeDesignsCard } from '../../homeDesigns/HomeDesignsCard';
import { useHomeRoomActions, useHomeWriteGuard } from '../../capture/useHomeRoomActions';
import { HomeFloorPlan } from '../../rooms/HomeFloorPlan';
import { HomeBlockCard, HomeBlockLinkCard, HomeBlockPanel } from '../../rooms/HomeBlockPanel';
import { HomePlacementPanel } from '../../rooms/HomePlacementPanel';
import { useBlockPlacement } from '../../rooms/useBlockPlacement';
import { useHomePlacement } from '../../rooms/useHomePlacement';
import { usePlanScrollLock } from '../../rooms/planScrollLock';
import { NameDialog } from '../../rooms/RoomDialogs';
import { colors, spacing, typography } from '../../theme';
import { announce } from '../../ui/announce';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { AppBar, Button, Card, EmptyState, IconButton, Screen, Spinner } from '../../ui';

type Dialog = { kind: 'home' } | { kind: 'level'; id: string; name: string };

/**
 * P3-2e E2: a saved home from `GET /homes/:id` alone (no capture ledger): floors, rooms, rename and the room actions.
 * P3-3e C8: a home with two or more placed rooms opens the 3D overview on top of this screen the first time it has data (`?auto=1`:
 * a load failure comes back here); the plan below stays the way back, and the 3D button reopens the overview.
 */
export default function HomeScreen() {
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const home = useHome(id);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const data = home.data;
  // The plan is drawn aligned to the walls: one angle per home.
  const viewAngle = useMemo(() => (data ? homeViewAngle(data as unknown as HomePlanInput) : 0), [data?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // "taramadan net alan" per room (P3-8c); the geometric `area` stays what the placement code reads.
  const netAreas = useMemo(() => {
    const out = new Map<string, number>();
    if (!data) return out;
    for (const level of data.levels) for (const r of homePlan(data as unknown as HomePlanInput, level.id).rooms) out.set(r.spaceId, r.netArea);
    return out;
  }, [data]);
  const roomActions = useHomeRoomActions(data);
  const placement = useHomePlacement(data, viewAngle);
  // P3-5b: a pending scan (a block of the rooms one scan session added) is placed as one piece; its mode and the single-room mode never run together.
  const blockMode = useBlockPlacement(data, viewAngle);
  // R2.4: while THIS phone's scan of a block is still running (or its final layout is not delivered, or rooms of it are still held, or its folder was
  // not read yet after a cold start) the block is not final: later rooms of the session would join the same block after it was placed. Scans of another
  // device, and sessions whose files are gone, are not on this phone: their blocks stay placeable. See `blockScanPending`.
  const scanSessions = useHomeCaptureStore((state) => state.sessions);
  const localSessions = useHomeCaptureStore((state) => state.localSessions);
  const scanRunning = (key: string) => blockScanPending(key, data?.id, { sessions: scanSessions, localSessions }, hasHomeCaptureStore());
  const mode = blockMode.active ? blockMode : placement;
  // The level tab the plan shows, so the layout mode opens on it.
  const [planLevel, setPlanLevel] = useState<string | null>(null);
  // P3-3d: leaving the screen (AppBar back, swipe back) with unplaced changes asks first.
  const navigation = useNavigation();
  const leaving = useRef(false);
  const { dirty, discard, active } = mode;
  const cancelLayout = mode.panel?.onCancel;
  useEffect(() => {
    if (!dirty) return;
    return navigation.addListener('beforeRemove', (event) => {
      if (leaving.current) return;
      event.preventDefault();
      Alert.alert(t('homes.placement.confirm.discardTitle'), undefined, [
        { text: t('homes.placement.confirm.keep'), style: 'cancel' },
        {
          text: t('homes.placement.confirm.discard'), style: 'destructive', onPress: () => {
            leaving.current = true;
            discard();
            // The dispatch re-enters this listener synchronously; if the action does not remove the screen after all, the next back asks again.
            try { navigation.dispatch(event.data.action); } finally { leaving.current = false; }
          },
        },
      ]);
    });
  }, [dirty, discard, navigation, t]);
  // Android hardware back inside the layout mode is "Cancel" (it exits the mode, or asks first when there are changes), not "leave the screen".
  useEffect(() => {
    if (!active || !cancelLayout) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { cancelLayout(); return true; });
    return () => subscription.remove();
  }, [active, cancelLayout]);
  const guarded = useHomeWriteGuard(id);
  const planScroll = usePlanScrollLock();
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!data || autoOpened.current) return;
    autoOpened.current = true;
    if (dollhouseRoomCount(data) >= 2) router.push(`/homes/${data.id}/3d?auto=1`);
  }, [data]);

  const header = <AppBar back title={data?.name ?? ''} actions={data ? <View style={{ flexDirection: 'row' }}>
    {hasDollhouseRooms(data) && <IconButton accessibilityLabel={t('homes.view3d')} icon={<Box size={20} color={colors.ink[700]} />} onPress={() => router.push(`/homes/${data.id}/3d`)} />}
    <IconButton accessibilityLabel={t('homes.renameHome')} icon={<Pencil size={20} color={colors.ink[700]} />} onPress={() => setDialog({ kind: 'home' })} />
  </View> : undefined} />;
  if (home.isError && !data) {
    return <Screen padded={false}>{header}<EmptyState title={t('common.error')} body={t('homes.loadError')} action={<Button onPress={() => { void home.refetch(); }}>{t('common.retry')}</Button>} /></Screen>;
  }
  if (!data) return <Screen padded={false}>{header}<Spinner /></Screen>;

  return <Screen padded={false}>
    {header}
    <ScrollView testID="home-scroll" scrollEnabled={planScroll.scrollEnabled} contentContainerStyle={{ padding: spacing.gutter, gap: spacing[5], paddingBottom: spacing[12] }}>
      <Text style={{ color: colors.ink[500] }}>{t('homes.summary', { rooms: data.spaces.length, floors: data.levels.length })}</Text>
      {/* The 3B opens as its own screen (the AppBar icon, or by itself for two placed rooms); this row says so, and says why when it cannot. */}
      {hasDollhouseRooms(data)
        ? <Button testID="home-open-3d" variant="secondary" onPress={() => router.push(`/homes/${data.id}/3d`)}>{t('homes.open3d')}</Button>
        : <Text testID="home-no-3d" style={{ color: colors.ink[500] }}>{t('homes.no3d')}</Text>}
      {/* P3-5a: a new scan session that adds rooms to this home (the new rooms are placed by hand, P3-5 §3). */}
      {/* `data.spaces` are the live rooms only (GET /homes/:id filters deleted ones); a full home cannot take more. */}
      {!mode.active && isHomeCaptureAvailable() && (data.spaces.length >= HOME_ROOMS_LIMIT
        ? <Text testID="home-add-rooms-full" style={{ color: colors.ink[500] }}>{t('capture.home.resume.full', { count: HOME_ROOMS_LIMIT })}</Text>
        : <View style={{ gap: spacing[2] }}>
          {/* The level tab the plan shows is the default start level of the new scan. */}
          <Button testID="home-add-rooms" variant="secondary" accessibilityHint={t('capture.home.resume.startHint')}
            onPress={() => router.push(`/rooms/capture?resumeHome=${encodeURIComponent(data.id)}${planLevel ? `&level=${encodeURIComponent(planLevel)}` : ''}`)}>{t('capture.home.resume.start')}</Button>
          {data.spaces.length > 0 && <Text testID="home-add-rooms-remaining" style={{ color: colors.ink[500] }}>{t('capture.home.resume.remaining', { count: HOME_ROOMS_LIMIT - data.spaces.length })}</Text>}
        </View>)}
      <Card testID="home-plan-card">
        {mode.view
          // P3-3d: the layout mode draws the draft laid over the home; one stable component, so the camera survives the switch.
          ? <HomeFloorPlan home={mode.displayHome ?? data} viewAngle={viewAngle} onMultiTouch={planScroll.onMultiTouch} layout={mode.view}
            levelId={mode.levelId ?? undefined} fitExtent={mode.fitExtent} onLevelChange={setPlanLevel} />
          : <HomeFloorPlan home={data} viewAngle={viewAngle} onMultiTouch={planScroll.onMultiTouch} selectedSpaceId={roomActions.selectedSpaceId}
            onLevelChange={setPlanLevel} onRoomPress={(spaceId) => { roomActions.openBySpaceId(spaceId); }} />}
      </Card>
      {blockMode.panel
        ? <Card testID="home-block-panel-card"><HomeBlockPanel model={blockMode.panel} /></Card>
        : placement.panel
          ? <Card testID="home-placement-card"><HomePlacementPanel model={placement.panel} /></Card>
          : <>
            {/* P3-5b: the scans that are not placed in the home yet: "N yeni oda yerleştirilmeyi bekliyor" / "Yerleştir". */}
            {blockMode.pending.map((block) => <HomeBlockCard key={block.key} block={block} waiting={scanRunning(block.key)} onPlace={() => blockMode.enter(block.key, planLevel)} />)}
            {blockMode.link && <HomeBlockLinkCard model={blockMode.link} />}
            {placement.canEnter && <Button testID="home-placement-enter" variant="secondary" onPress={() => placement.enter(planLevel)}>{t('homes.placement.enter')}</Button>}
          </>}
      {!mode.active && <HomeStairsCard home={data} />}
      {!mode.active && <HomeOverlapCard home={data} />}
      {!mode.active && <HomeDesignsCard home={data} />}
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
            room.invalid ? null : t('homes.netArea', { area: (netAreas.get(space.id) ?? polygonArea(room.floorPolygon)).toFixed(1) }),
            room.invalid ? null : t('homes.doorLinks', { count: doorLinkCount(data.connections, space.id) }),
          ].filter(Boolean) as string[];
          return <Card key={space.id} testID={`home-room-${space.id}`}>
            {room.invalid
              ? <View accessible accessibilityLabel={`${room.name}, ${t('homes.invalidRoom')}`} style={{ minHeight: 44, justifyContent: 'center', gap: spacing[1] }}>
                <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{room.name}</Text>
                <Text style={{ color: colors.ink[500] }}>{t('homes.invalidRoom')}</Text>
              </View>
              : <Pressable accessibilityRole="button" accessibilityLabel={[room.name, ...parts].join(', ')} accessibilityHint={t('homes.roomActions', { name: room.name })} onPress={() => { roomActions.openBySpaceId(space.id); }} style={{ minHeight: 44, justifyContent: 'center', gap: spacing[1] }}>
                <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{room.name}</Text>
                <Text style={{ color: colors.ink[500] }}>{parts.join(' · ')}</Text>
              </Pressable>}
          </Card>;
        })}
      </View>)}
      {!mode.active && <HomeAreaTableCard home={data} />}
    </ScrollView>
    {roomActions.element}
    {dialog?.kind === 'home' && <NameDialog title={t('homes.renameHome')} initial={data.name} onClose={() => setDialog(null)}
      onSave={(name) => guarded(async () => { await renameHome(data.id, name, data.updatedAt); announce(t('homes.renamed', { name })); }, () => setDialog(null))} />}
    {dialog?.kind === 'level' && <NameDialog title={t('homes.renameFloor')} initial={dialog.name} onClose={() => setDialog(null)}
      onSave={(name) => guarded(async () => { await renameHomeLevel(data.id, dialog.id, name, data.updatedAt); announce(t('homes.renamed', { name })); }, () => setDialog(null))} />}
  </Screen>;
}
