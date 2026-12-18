import { quotaParams, ApiError, type DesignListItem, type Room } from '@keyif/api-client';
import { Redirect, router, useFocusEffect } from 'expo-router';
import { ChevronRight, House, MoreHorizontal, Plus, Sofa } from 'lucide-react-native';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../api/client';
import { useSession } from '../../auth/session';
import { pruneCaptureSummaries } from '../../capture/summaryStorage';
import { fetchHome, homeKey, useHomes, type HomeSummary } from '../../capture/homeCapture.api';
import { groupRoomsByHome } from '../../capture/savedHomes';
import { SavedRoomOpenings } from '../../capture/SavedRoomOpenings';
import { GuestGate } from '../../auth/GuestGate';
import { BuildingsEntry } from '../../buildings/BuildingsEntry';
import { HomePlanThumbnail } from '../../rooms/HomeFloorPlan';
import { openRoom as openRoomDesign } from '../../rooms/openRoom';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { planName } from '../../account/model';
import { designCost, newRoomDestination, quotaLine, relativeTime, shouldShowRoomsOnboarding } from '../../rooms/model';
import { ActionSheet, ConfirmDialog, NameDialog, type Action } from '../../rooms/RoomDialogs';
import { deleteDesign, deleteRoom, duplicateDesign, refreshRooms, renameDesign, renameRoom, useDesigns, useRooms } from '../../rooms/rooms.api';
import { colors, radii, spacing, typography } from '../../theme';
import { Button, Card, EmptyState, IconButton, Screen, Spinner, toast } from '../../ui';

const HOMES_WAIT_MS = 3000;
type Selected = { kind: 'room'; item: Room } | { kind: 'design'; item: DesignListItem };
type Dialog = { type: 'rename' | 'delete'; selected: Selected } | null;
/** Thumbnails are fetched for the first sections only (at most 5 detail reads per list load). */
const THUMBNAIL_SECTIONS = 5;
/** P3-3a A3: the home's default level as outlines; a house icon while loading, on error or when nothing is placed. */
function HomeThumbnail({ home }: { home: HomeSummary }) {
  // The plain home key is shared with the home screen, so opening it reuses this read. A summary newer than the cached
  // detail refetches once per summary version (the ref stops a loop if the server's two timestamps ever disagree).
  const detail = useQuery({ queryKey: homeKey(home.id), queryFn: () => fetchHome(home.id), staleTime: 60_000, retry: false });
  const refetched = useRef<string | null>(null);
  const { refetch } = detail;
  useEffect(() => {
    if (detail.data && detail.data.updatedAt !== home.updatedAt && refetched.current !== home.updatedAt && !detail.isFetching) {
      refetched.current = home.updatedAt;
      void refetch();
    }
  }, [detail.data, detail.isFetching, home.updatedAt, refetch]);
  const icon = <View testID={`home-thumb-icon-${home.id}`} accessible={false} style={{ width: 64, height: 48, alignItems: 'center', justifyContent: 'center' }}><House size={24} color={colors.ink[300]} /></View>;
  if (!detail.data) return icon;
  return <HomePlanThumbnail home={detail.data} testID={`home-thumb-${home.id}`} fallback={icon} />;
}
const titleStyle = { color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold } as const;

export default function RoomsScreen() {
  const { t, i18n } = useTranslation();
  const authenticated = useSession((s) => s.status === 'authenticated');
  const me = useMe();
  const rooms = useRooms(authenticated);
  const designs = useDesigns(authenticated);
  const homes = useHomes(authenticated);
  const owner = useSession((s) => s.principal?.id);
  useEffect(() => {
    if (authenticated && owner && rooms.data && !rooms.isFetching && !rooms.isError) {
      void pruneCaptureSummaries(owner, rooms.data.map((room) => room.id), rooms.dataUpdatedAt).catch(() => {});
    }
  }, [authenticated, owner, rooms.data, rooms.dataUpdatedAt, rooms.isFetching, rooms.isError]);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [openingsRoom, setOpeningsRoom] = useState<Room | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);
  // Hold the list until the homes list settled (or ~3 s passed), so the rows do not jump into sections.
  const [homesWaitOver, setHomesWaitOver] = useState(false);
  const homesPending = !!homes.isPending;
  useEffect(() => {
    if (!authenticated || !homesPending) return undefined;
    const timer = setTimeout(() => setHomesWaitOver(true), HOMES_WAIT_MS);
    return () => clearTimeout(timer);
  }, [authenticated, homesPending]);
  useFocusEffect(useCallback(() => {
    if (authenticated) { setNow(Date.now()); void refreshRooms(); }
  }, [authenticated]));
  if (!authenticated) return <GuestGate feature="rooms" returnTo="/rooms" />;
  if (shouldShowRoomsOnboarding(authenticated, me.data)) return <Redirect href="/rooms/onboarding" />;
  const roomRows = rooms.data ?? [];
  // P3-2e: a failed homes list falls back to the flat list, without an error banner.
  const groups = groupRoomsByHome(roomRows, Array.isArray(homes.data) ? homes.data : undefined, i18n.language);
  const designRows = designs.data ?? [];
  const quota = me.data?.entitlements.rooms;
  const openDesign = (id: string) => router.push({ pathname: '/editor/[designId]', params: { designId: id } });
  async function run(action: () => Promise<void>) {
    if (busy) return;
    try { setBusy(true); await action(); }
    catch (error) {
      if (error instanceof ApiError && error.code === 'QUOTA_EXCEEDED') router.push({ pathname: '/plans', params: quotaParams(error.details) });
      else toast.show(t('common.error'));
    } finally { setBusy(false); }
  }
  async function openRoom(room: Room) { await run(() => openRoomDesign(room)); }
  async function newDesign(room: Room) { await run(() => openRoomDesign(room, true)); }
  function actionsFor(target: Selected): Action[] {
    if (target.kind === 'room') {
      const item = target.item;
      return [
      { label: t('rooms.open'), onPress: () => { void openRoom(item); } },
      ...(item.source === 'CAPTURE' ? [{ label: t('scanSummary.title'), onPress: () => router.push({ pathname: '/rooms/[id]/scan-summary', params: { id: item.id } }) }] : []),
      ...(item.source === 'CAPTURE' && item.homeId && item.spaceId ? [{ label: t('rooms.homeSections.openings'), onPress: () => setOpeningsRoom(item) }] : []),
      { label: t('rooms.rename'), onPress: () => setDialog({ type: 'rename', selected: target }) },
      { label: t('rooms.newDesign'), onPress: () => { void newDesign(item); } },
      { label: t('rooms.delete'), destructive: true, onPress: () => setDialog({ type: 'delete', selected: target }) },
    ];
    }
    const item = target.item;
    return [
      { label: t('rooms.open'), onPress: () => openDesign(item.id) },
      ...(me.data?.role === 'END_USER' ? [{ label: t('messages.askDesign'), onPress: () => router.push({ pathname: '/messages/new', params: { design: item.id } }) }] : []),
      { label: t('rooms.rename'), onPress: () => setDialog({ type: 'rename', selected: target }) },
      { label: t('rooms.duplicate'), onPress: () => { void run(() => duplicateDesign(item.id)); } },
      { label: t('rooms.delete'), destructive: true, onPress: () => setDialog({ type: 'delete', selected: target }) },
    ];
  }
  const renderRoom = (room: Room) => <Card key={room.id} testID={`room-row-${room.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} accessibilityLabel={[t('rooms.openNamed', { name: room.name }), room.source === 'CAPTURE' && room.captureStatus === 'NEEDS_USER' ? t('roomCheck.badge') : ''].filter(Boolean).join(' · ')} onPress={() => { void openRoom(room); }} style={{ minHeight: 44, flex: 1, justifyContent: 'center', gap: spacing[1] }}><Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{room.name}</Text><Text style={{ color: colors.ink[500] }}>{t(`rooms.sources.${room.source}`)} · {t('rooms.updated', { time: relativeTime(room.updatedAt, now, t) })}</Text></Pressable>
        {room.source === 'CAPTURE' && room.captureStatus === 'NEEDS_USER' && <Pressable testID={`room-check-badge-${room.id}`}
          accessibilityRole="button" accessibilityLabel={t('roomCheck.badgeNamed', { name: room.name })}
          onPress={() => router.push({ pathname: '/rooms/[id]/scan-summary', params: { id: room.id } })}
          style={{ minWidth: 44, minHeight: 44, justifyContent: 'center', padding: spacing[2], borderRadius: 8, backgroundColor: colors.emerald[100] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('roomCheck.badge')}</Text>
        </Pressable>}
        <IconButton accessibilityLabel={t('rooms.actionsFor', { name: room.name })} icon={<MoreHorizontal size={22} color={colors.ink[700]} />} onPress={() => setSelected({ kind: 'room', item: room })} />
      </Card>;
  const error = rooms.isError || designs.isError || me.isError;
  return <Screen padded={false}><ScrollView contentContainerStyle={{ padding: spacing.gutter, gap: spacing[5], paddingBottom: spacing[12] }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void refreshRooms().finally(() => setRefreshing(false)); }} />}>
    <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{t('nav.rooms')}</Text>
    {quota && <Text testID="rooms-quota" style={{ color: colors.ink[700] }}>{quotaLine(quota.used, quota.limit, me.data ? planName(me.data.entitlements.plan, t) : '', t)}</Text>}
    {/* P3-8a R3-8 (Q2): "Binalarım", only for a user who has a building; it asks nothing when the server lacks `building-massing@1`. */}
    <BuildingsEntry enabled={authenticated} />
    {error ? <EmptyState title={t('common.error')} body={t('rooms.loadError')} action={<Button onPress={() => { void refreshRooms(); }}>{t('common.retry')}</Button>} /> : rooms.isPending || designs.isPending || (homesPending && !homesWaitOver) ? <Spinner /> : <>
      <Pressable accessibilityRole="button" accessibilityLabel={t('rooms.newRoom')} onPress={() => router.push(quota ? newRoomDestination(quota.used, quota.limit) : '/rooms/new')} style={{ minHeight: 72, padding: spacing[4], borderRadius: radii.card, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.emerald[500], backgroundColor: colors.emerald[100], flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}><Plus size={24} color={colors.emerald[600]} /><Text style={titleStyle}>{t('rooms.newRoom')}</Text></Pressable>
      <Text style={titleStyle}>{t('rooms.yourRooms')}</Text>
      {roomRows.length === 0 ? <EmptyState icon={<Sofa size={32} color={colors.ink[300]} />} title={t('rooms.emptyRooms')} body={t('rooms.emptyRoomsBody')} /> : <>
        {groups.sections.map(({ home, rooms: sectionRooms }, index) => <View key={home.id} testID={`home-section-${home.id}`} style={{ gap: spacing[3] }}>
          <View style={{ gap: spacing[1] }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
              {index < THUMBNAIL_SECTIONS && <HomeThumbnail home={home} />}
              <Text accessibilityRole="header" style={[titleStyle, { flex: 1 }]}>{home.name}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={t('rooms.homeSections.openHome', { name: home.name, rooms: home.spaceCount, floors: home.levelCount })} onPress={() => router.push({ pathname: '/homes/[id]', params: { id: home.id } })} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
              <Text style={{ flex: 1, color: colors.ink[500] }}>{t('rooms.homeSections.summary', { rooms: home.spaceCount, floors: home.levelCount })}</Text>
              <ChevronRight size={22} color={colors.ink[700]} />
            </Pressable>
          </View>
          {sectionRooms.map(renderRoom)}
        </View>)}
        {groups.sections.length > 0 && groups.plain.length > 0 && <Text style={titleStyle}>{t('rooms.homeSections.plain')}</Text>}
        {groups.plain.map(renderRoom)}
      </>}
      <Text style={titleStyle}>{t('rooms.savedDesigns')}</Text>
      {designRows.length === 0 ? <Text style={{ color: colors.ink[500] }}>{t('rooms.emptyDesigns')}</Text> : designRows.map((design) => <Card key={design.id} testID={`saved-design-row-${design.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('rooms.openNamed', { name: design.name })} onPress={() => openDesign(design.id)} style={{ minHeight: 44, flex: 1, justifyContent: 'center', gap: spacing[1] }}><Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{design.name}</Text><Text style={{ color: colors.ink[500] }}>{t('rooms.designMeta', { version: design.version, time: relativeTime(design.updatedAt, now, t) })}{designCost(design, i18n.language) ? ` · ${designCost(design, i18n.language)}` : ''}</Text></Pressable>
        <IconButton accessibilityLabel={t('rooms.actionsFor', { name: design.name })} icon={<MoreHorizontal size={22} color={colors.ink[700]} />} onPress={() => setSelected({ kind: 'design', item: design })} />
      </Card>)}
    </>}
    {busy && <Text accessibilityLiveRegion="polite" style={{ color: colors.ink[500] }}>{t('common.loading')}</Text>}
  </ScrollView>
    {openingsRoom?.homeId && <SavedRoomOpenings homeId={openingsRoom.homeId} roomId={openingsRoom.id} roomName={openingsRoom.name} spaceId={openingsRoom.spaceId} onClose={() => setOpeningsRoom(null)} />}
    {selected && <ActionSheet title={selected.item.name} actions={actionsFor(selected)} onClose={() => setSelected(null)} />}
    {dialog?.type === 'rename' && <NameDialog title={t('rooms.rename')} initial={dialog.selected.item.name} onClose={() => setDialog(null)} onSave={async (name) => { try { if (dialog.selected.kind === 'room') await renameRoom(dialog.selected.item.id, name); else await renameDesign(dialog.selected.item.id, name); setDialog(null); } catch { toast.show(t('common.error')); } }} />}
    {dialog?.type === 'delete' && <ConfirmDialog title={t('rooms.deleteConfirm', { name: dialog.selected.item.name })} onClose={() => setDialog(null)} onConfirm={async () => { try { if (dialog.selected.kind === 'room') await deleteRoom(dialog.selected.item.id); else await deleteDesign(dialog.selected.item.id); setDialog(null); } catch { toast.show(t('common.error')); } }} />}
  </Screen>;
}
