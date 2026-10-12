import { router } from 'expo-router';
import { Bell } from 'lucide-react-native';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { notificationsFor } from '../account/model';
import { useMe } from '../api/client';
import { useUnreadCount } from '../messaging/messaging.api';
import { colors, spacing } from '../theme';
import { AppBar, EmptyState, ListGroup, ListRow, Screen } from '../ui';

export default function Notifications() {
  const { t } = useTranslation();
  const me = useMe();
  const unread = useUnreadCount();
  const items = notificationsFor(me.data, unread.data?.unread ?? 0);
  return <Screen scroll padded={false}><AppBar title={t('notifications.title')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      {items.length ? <ListGroup>{items.map((item) => <ListRow key={item.key}
        title={item.key === 'messages' ? t('messages.unread', { count: item.count }) : item.key === 'verify' ? t('notifications.verify') : t('account.quotaNotification', { used: item.used, limit: item.limit })}
        onPress={() => router.push(item.destination)} />)}</ListGroup>
        : <EmptyState icon={<Bell size={28} color={colors.ink[300]} />} title={t('notifications.empty')} body={t('account.notificationsEmptyBody')} />}
    </View>
  </Screen>;
}
