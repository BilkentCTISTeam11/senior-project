import type { ThreadSummary } from '@keyif/api-client';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { MessageSquare, PencilRuler } from 'lucide-react-native';
import { FlatList, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../api/client';
import { inboxAccess } from '../../messaging/designs';
import { useSession } from '../../auth/session';
import { GuestGate } from '../../auth/GuestGate';
import { useInquiries } from '../../messaging/messaging.api';
import { badgeLabel, excerpt, relativeTime, unreadFirst } from '../../messaging/model';
import { colors, radii, spacing, typography } from '../../theme';
import { Button, EmptyState, Screen, Spinner } from '../../ui';

export default function MessagesScreen() {
  const signedIn = useSession((state) => state.status === 'authenticated');
  if (!signedIn) return <GuestGate feature="messages" returnTo="/messages" />;
  return <InquiryList />;
}

function InquiryList() {
  const { t } = useTranslation();
  const me = useMe();
  const access = inboxAccess(me.data);
  const vendor = access === 'vendor';
  const inquiries = useInquiries(vendor ? 'vendor' : 'user', access === 'vendor' || access === 'user');
  if (access === 'loading') return <Screen>{me.isError ? <><Text>{t('common.error')}</Text><Button onPress={() => { void me.refetch(); }}>{t('common.retry')}</Button></> : <Spinner />}</Screen>;
  return <Screen>
    <Text accessibilityRole="header" maxFontSizeMultiplier={1.3} adjustsFontSizeToFit numberOfLines={1} style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold, marginBottom: spacing[4] }}>{t('nav.messages')}</Text>
    {access === 'waiting' ? <View testID="vendor-inbox-waiting" style={{ flex: 1 }}><EmptyState icon={<MessageSquare size={40} color={colors.emerald[600]} />} title={t('messages.vendorWaitingTitle')} body={t('messages.vendorWaiting')} /></View> : <>
    {inquiries.isError && <View style={{ gap: spacing[2], marginBottom: spacing[3] }}><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void inquiries.refetch(); }}>{t('common.retry')}</Button></View>}
    {inquiries.isPending ? <Spinner /> : <FlatList data={unreadFirst(inquiries.data ?? [])} keyExtractor={(item) => item.id}
      refreshing={inquiries.isRefetching} onRefresh={() => { void inquiries.refetch(); }}
      contentContainerStyle={{ flexGrow: 1, paddingBottom: spacing[4] }}
      ListEmptyComponent={!inquiries.isError ? <EmptyState icon={<MessageSquare size={40} color={colors.emerald[600]} />} title={t('messages.emptyTitle')} body={t('messages.emptyBody')} /> : null}
      renderItem={({ item }) => <InquiryRow item={item} vendor={vendor} />} />}
    </>}
  </Screen>;
}

function InquiryRow({ item, vendor }: { item: ThreadSummary; vendor: boolean }) {
  const { t } = useTranslation();
  const party = vendor ? item.user.name : item.vendor.companyName;
  const subject = item.product?.name ?? (item.designName ? t('messages.designSubject', { name: item.designName }) : t('messages.general'));
  const unread = item.unreadCount > 0;
  return <Pressable testID={`inquiry-${item.id}`} accessibilityRole="button"
        accessibilityLabel={`${item.unreadCount ? `${t('messages.unread', { count: item.unreadCount })}, ` : ''}${party}, ${subject}, ${excerpt(item, t('messages.you'))}, ${relativeTime(item.lastMessageAt, t)}`}
        onPress={() => router.push({ pathname: '/messages/[id]', params: { id: item.id } })}
        style={{ minHeight: 88, flexDirection: 'row', alignItems: 'center', gap: spacing[3], padding: spacing[3], marginBottom: spacing[2], borderRadius: radii.card, backgroundColor: unread ? colors.emerald[50] : colors.white, overflow: 'hidden' }}>
        {unread && <View testID={`inquiry-unread-accent-${item.id}`} accessible={false} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, backgroundColor: colors.emerald[600] }} />}
        {item.product?.thumbnailUrl ? <Image source={{ uri: item.product.thumbnailUrl }} style={{ width: 52, height: 52, borderRadius: radii.md }} /> : <View testID={`inquiry-placeholder-${item.id}`} accessible={false} style={{ width: 52, height: 52, borderRadius: radii.md, backgroundColor: colors.emerald[100], alignItems: 'center', justifyContent: 'center' }}><PencilRuler size={24} color={colors.emerald[600]} /></View>}
        <View style={{ flex: 1, gap: spacing[1] }}><Text testID={`inquiry-party-${item.id}`} style={{ color: colors.ink[950], fontWeight: unread ? typography.weights.bold : typography.weights.semibold }}>{party}</Text>
          <Text testID={`inquiry-subject-${item.id}`} numberOfLines={1} style={{ color: unread ? colors.ink[950] : colors.ink[700], fontWeight: unread ? typography.weights.semibold : undefined }}>{subject}</Text>
          <Text testID={`inquiry-excerpt-${item.id}`} numberOfLines={2} style={{ color: unread ? colors.ink[700] : colors.ink[500], fontWeight: unread ? typography.weights.semibold : undefined }}>{excerpt(item, t('messages.you'))}</Text>
          <Text testID={`inquiry-time-${item.id}`} style={{ fontSize: typography.sizes[11], color: unread ? colors.emerald[700] : colors.ink[500] }}>{relativeTime(item.lastMessageAt, t)}</Text></View>
        {!!item.unreadCount && <Text style={{ flexShrink: 0, color: colors.white, backgroundColor: colors.emerald[600], paddingHorizontal: spacing[2], borderRadius: radii.pill }}>{badgeLabel(item.unreadCount)}</Text>}
      </Pressable>;
}
