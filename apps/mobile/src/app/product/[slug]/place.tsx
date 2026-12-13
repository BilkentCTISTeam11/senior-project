import { quotaParams, ApiError } from '@keyif/api-client';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../../api/client';
import { validCompose } from '../../../editor/bridge';
import { useSession } from '../../../auth/session';
import { useProduct } from '../../../catalog/queries';
import { newRoomDestination, relativeTime } from '../../../rooms/model';
import { groupDesignsByRoom, placeReturnTo, placementSearch } from '../../../rooms/placement';
import { createDesign, useDesigns, useRooms } from '../../../rooms/rooms.api';
import { colors, spacing, typography } from '../../../theme';
import { AppBar, Button, Card, EmptyState, Screen, Spinner, toast } from '../../../ui';

export default function PlaceProduct() {
  const { slug, compose: rawCompose } = useLocalSearchParams<{ slug?: string; compose?: string }>();
  const compose = validCompose(rawCompose);
  const { t } = useTranslation();
  const authenticated = useSession((state) => state.status === 'authenticated');
  const product = useProduct(slug);
  const rooms = useRooms(authenticated);
  const designs = useDesigns(authenticated);
  const me = useMe();
  const [busy, setBusy] = useState<string | null>(null);
  const status = useSession((state) => state.status);
  if (status === 'guest') return <Redirect href={{ pathname: '/auth/gate', params: { feature: 'rooms', returnTo: placeReturnTo(slug, compose) } }} />;
  const p = product.data;
  // With `compose` the web editor ignores `place` (MOD-3b), so the loaded product's own id is fine even when the
  // configurator's first module was a different product.
  // A valid `compose` skips the GLB gate below: the editor builds the group from the system, not from this module.
  const place = placementSearch(p?.id, compose);
  const open = (id: string) => router.push(`/editor/${id}${place}`);
  async function newDesign(roomId: string, name: string) {
    if (busy) return;
    setBusy(roomId);
    try { const design = await createDesign(roomId, name); open(design.id); }
    catch (error) {
      if (error instanceof ApiError && error.code === 'QUOTA_EXCEEDED') router.push(`/plans?${new URLSearchParams(quotaParams(error.details))}`);
      else toast.show(t('common.error'));
    } finally { setBusy(null); }
  }
  function newRoom() {
    const quota = me.data?.entitlements.rooms;
    if (!quota) return;
    const target = newRoomDestination(quota.used, quota.limit);
    router.push(target === '/rooms/new' ? `${target}${place}` : target);
  }
  return <Screen scroll padded={false}>
    <AppBar title={t('placement.savedRoom')} back safeArea={false} />
    {product.isPending || rooms.isPending || designs.isPending || me.isPending ? <Spinner />
      : product.isError || rooms.isError || designs.isError || me.isError ? <EmptyState title={t('common.error')} body={t('rooms.loadError')} action={<Button onPress={() => { void product.refetch(); void rooms.refetch(); void designs.refetch(); void me.refetch(); }}>{t('common.retry')}</Button>} />
      : !p || (!compose && !p.asset?.glbUrl) || !place ? <EmptyState title={t('mobile.productUnavailable')} body={t('catalog.no3dCannotPlace')} />
      : <View testID="place-room-picker" style={{ padding: spacing.gutter, gap: spacing[4] }}>
        <Text accessibilityRole="header" style={{ fontSize: typography.sizes[20], color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('placement.choose', { name: p.name })}</Text>
        {rooms.data?.length === 0 ? <EmptyState title={t('rooms.emptyRooms')} body={t('rooms.emptyRoomsBody')} action={<Button testID="place-create-room" onPress={newRoom}>{t('placement.createRoom')}</Button>} />
          : groupDesignsByRoom(rooms.data ?? [], designs.data ?? []).map(({ room, designs: saved }) => <Card key={room.id} style={{ gap: spacing[3] }}>
            <Text accessibilityRole="header" style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{room.name}</Text>
            {saved.length === 0 ? <Button testID={`place-room-${room.id}`} loading={busy === room.id} disabled={busy !== null} onPress={() => { void newDesign(room.id, room.name); }}>{t('placement.here')}</Button>
              : saved.map((design) => <View key={design.id} style={{ gap: spacing[2], paddingTop: spacing[2] }}>
                <Text style={{ color: colors.ink[950] }}>{design.name}</Text>
                <Text style={{ color: colors.ink[500] }}>{t('rooms.designMeta', { version: design.version, time: relativeTime(design.updatedAt, Date.now(), t) })}</Text>
                <Button testID={`place-design-${design.id}`} disabled={busy !== null} onPress={() => open(design.id)}>{t('placement.here')}</Button>
              </View>)}
          </Card>)}
      </View>}
  </Screen>;
}
