import type { InboxItem } from '@keyif/api-client';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { FlatList, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { relativeTime } from '../messaging/model';
import { colors, radii, spacing, typography } from '../theme';
import { Button, Chip, ChipRow, EmptyState, Screen, Spinner } from '../ui';
import { badgeOf, MAX_LIMIT, PAGE_SIZE, requestNumber, useInboxOverview, useReadAll, type InboxFilter } from './inbox.api';
import { useVendorMe } from './vendor.api';

const filters: InboxFilter[] = ['all', 'unread', 'awaiting', 'closed', 'routed', 'priority'];
export function VendorInbox() {
  const { t } = useTranslation();
  const vendor = useVendorMe();
  const approved = vendor.data?.status === 'APPROVED';
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [grown, setGrown] = useState({ key: '', limit: PAGE_SIZE });
  const key = `${filter}|${q}`;
  const limit = grown.key === key ? grown.limit : PAGE_SIZE;
  useEffect(() => { const timer = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(timer); }, [search]);
  const overview = useInboxOverview(filter, q, limit);
  const readAll = useReadAll();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try { await Promise.all([overview.refetch(), vendor.refetch()]); } finally { setRefreshing(false); }
  };
  const [confirm, setConfirm] = useState(false);
  const data = overview.data;
  return <Screen>
    <Text accessibilityRole="header" maxFontSizeMultiplier={1.6} style={{ fontSize: typography.sizes[24], fontWeight: '700', color: colors.ink[950] }}>{t('roleShell.inbox')}</Text>
    {vendor.data && ['SUSPENDED', 'REJECTED'].includes(vendor.data.status) && <Text accessibilityRole="alert" testID="inbox-read-only" style={{ marginVertical: spacing[2] }}>{t('vendorMessaging.readOnly')}</Text>}
    <TextInput testID="inbox-search" maxFontSizeMultiplier={1.6} accessibilityLabel={t('vendorInbox.search')} placeholder={t('vendorInbox.search')} value={search} onChangeText={setSearch} style={{ minHeight: 44, padding: spacing[3], borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.md, marginVertical: spacing[2] }} />
    <View style={{ marginBottom: spacing[2] }}><ChipRow>{filters.map((value) => <Chip key={value} testID={`inbox-filter-${value}`} active={filter === value} aria-pressed={filter === value} onPress={() => setFilter(value)}>{`${t(`vendorInbox.filter.${value}`)} (${data?.metrics[value === 'all' ? 'total' : value] ?? 0})`}</Chip>)}</ChipRow></View>
    {approved && <Button testID="inbox-read-all" variant="ghost" disabled={!data?.metrics.unread || readAll.isPending} onPress={() => setConfirm(true)}>{t('vendorInbox.readAll')}</Button>}
    {(overview.isError || vendor.isError || readAll.isError) && <View><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void overview.refetch(); void vendor.refetch(); readAll.reset(); }}>{t('common.retry')}</Button></View>}
    {data && overview.isFetching && !refreshing && <View testID="inbox-fetching"><Spinner /></View>}
    {overview.isPending && !data ? <Spinner /> : <FlatList testID="vendor-inbox-list" data={data?.items ?? []} keyExtractor={(item) => item.id} refreshing={refreshing} onRefresh={() => { void refresh(); }} contentContainerStyle={{ flexGrow: 1, paddingBottom: spacing[4] }}
      ListEmptyComponent={!overview.isError ? <EmptyState title={t('messages.emptyTitle')} body={t(vendor.data?.status === 'PENDING' && !data?.metrics.total ? 'messages.vendorPendingEmpty' : data?.metrics.total ? 'vendorInbox.noMatch' : 'vendorInbox.empty')} /> : null}
      ListFooterComponent={data?.hasMore ? limit < MAX_LIMIT ? <Button testID="inbox-load-more" disabled={overview.isFetching} variant="secondary" onPress={() => setGrown({ key, limit: Math.min(MAX_LIMIT, limit + PAGE_SIZE) })}>{t('vendorInbox.loadMore', { shown: data.items.length, total: data.total })}</Button> : <Text testID="inbox-refine">{t('vendorInbox.refine')}</Text> : null}
      renderItem={({ item }) => <InboxRow item={item} />} />}
    {confirm && <Modal transparent animationType="fade" onRequestClose={() => setConfirm(false)}><View style={{ flex: 1, justifyContent: 'center', padding: spacing.gutter, backgroundColor: '#0008' }}><View accessibilityViewIsModal style={{ backgroundColor: colors.white, padding: spacing.gutter, borderRadius: radii.card, gap: spacing[3] }}>
      <Text accessibilityRole="header">{t('vendorInbox.readAllConfirm')}</Text>
      <Button testID="inbox-confirm-read-all" disabled={!approved} onPress={() => { setConfirm(false); if (approved) readAll.mutate(); }}>{t('vendorInbox.readAll')}</Button>
      <Button variant="ghost" onPress={() => setConfirm(false)}>{t('common.cancel')}</Button>
    </View></View></Modal>}
  </Screen>;
}
function InboxRow({ item }: { item: InboxItem }) {
  const { t } = useTranslation();
  const subject = item.product?.name ?? t(item.source === 'DESIGN' ? 'vendorInbox.design' : 'vendorInbox.storeSubject');
  const unread = item.unreadCount > 0;
  const excerpt = item.lastMessage ? `${item.lastMessage.fromCustomer ? '' : `${t('messages.you')}: `}${item.lastMessage.body}` : '';
  const time = relativeTime(item.lastMessageAt, t);
  const number = requestNumber(item.number);
  const badge = t(`vendorInbox.badge.${badgeOf(item)}`);
  return <Pressable testID={`inquiry-${item.id}`} accessibilityRole="button" accessibilityLabel={`${unread ? `${t('messages.unread', { count: item.unreadCount })}, ` : ''}${item.customer.name}, ${subject}, ${number}, ${badge}, ${excerpt}, ${time}`} onPress={() => router.push({ pathname: '/messages/[id]', params: { id: item.id } })}
    style={{ minHeight: 88, padding: spacing[3], marginVertical: spacing[1], borderRadius: radii.card, backgroundColor: unread ? colors.emerald[50] : colors.white, overflow: 'hidden', gap: spacing[1] }}>
    {unread && <View testID={`inquiry-unread-accent-${item.id}`} accessible={false} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, backgroundColor: colors.emerald[600] }} />}
    <Text style={{ color: colors.ink[950], fontWeight: unread ? '700' : '600' }}>{item.customer.name}</Text>
    <Text style={{ color: colors.ink[700], fontWeight: unread ? '600' : '400' }}>{subject} · {number}</Text>
    <Text numberOfLines={2} style={{ color: colors.ink[700], fontWeight: unread ? '600' : '400' }}>{excerpt}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}><Text style={{ color: colors.emerald[700] }}>{badge}</Text><Text style={{ color: colors.ink[500] }}>{time}</Text></View>
  </Pressable>;
}
