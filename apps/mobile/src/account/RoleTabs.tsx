import { Tabs } from 'expo-router';
import { Compass, MessageSquare, User } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { badgeLabel } from '../messaging/model';
import { useUnreadCount } from '../messaging/messaging.api';
import { colors, typography } from '../theme';

export function RoleTabs({ vendor = false }: { vendor?: boolean }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const unread = useUnreadCount(vendor);
  const screens = [
    <Tabs.Screen key="overview" name={vendor ? 'vendor' : 'admin'} options={{ title: t('roleShell.overview'), tabBarAccessibilityLabel: t('roleShell.overview'), tabBarIcon: ({ color }) => <Compass color={color} size={24} /> }} />,
    ...(vendor ? [<Tabs.Screen key="inbox" name="inbox" options={{ title: t('roleShell.inbox'), tabBarBadge: badgeLabel(unread.data?.unread ?? 0), tabBarBadgeStyle: { backgroundColor: colors.emerald[600], color: colors.white }, tabBarAccessibilityLabel: unread.data?.unread ? `${t('roleShell.inbox')}, ${t('messages.unread', { count: unread.data.unread })}` : t('roleShell.inbox'), tabBarIcon: ({ color }) => <MessageSquare color={color} size={24} /> }} />] : []),
    <Tabs.Screen key="more" name={vendor ? 'vendor-more' : 'admin-more'} options={{ title: t('roleShell.more'), tabBarAccessibilityLabel: t('roleShell.more'), tabBarIcon: ({ color }) => <User color={color} size={24} /> }} />
  ];
  return <Tabs initialRouteName={vendor ? 'vendor' : 'admin'} screenOptions={{ headerShown: false, tabBarActiveTintColor: colors.emerald[600], tabBarInactiveTintColor: colors.ink[500], tabBarStyle: { backgroundColor: colors.white, borderTopColor: colors.ink[200], borderTopWidth: 1, minHeight: 60 + insets.bottom, paddingBottom: insets.bottom }, tabBarLabelStyle: { fontSize: typography.sizes[11], fontWeight: typography.weights.medium }, tabBarItemStyle: { minHeight: 44 } }}>{screens}</Tabs>;
}
