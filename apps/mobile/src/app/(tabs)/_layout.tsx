import { Tabs } from 'expo-router';
import { Compass, MessageSquare, Sofa, User } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, typography } from '../../theme';

import { useUnreadCount } from '../../messaging/messaging.api';
import { badgeLabel } from '../../messaging/model';

const iconSize = 24;

export default function TabsLayout() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const unread = useUnreadCount();
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: colors.emerald[600], tabBarInactiveTintColor: colors.ink[500], tabBarStyle: { backgroundColor: colors.white, borderTopColor: colors.ink[200], borderTopWidth: 1, minHeight: 60 + insets.bottom, paddingBottom: insets.bottom }, tabBarLabelStyle: { fontSize: typography.sizes[11], fontWeight: typography.weights.medium }, tabBarItemStyle: { minHeight: 44 } }}>
      <Tabs.Screen
        name="index"
        options={{
          title: t('nav.discover'),
          tabBarIcon: ({ color }) => <Compass color={color} size={iconSize} />,
        }}
      />
      <Tabs.Screen
        name="rooms"
        options={{
          title: t('nav.rooms'),
          tabBarIcon: ({ color }) => <Sofa color={color} size={iconSize} />,
        }}
      />
      <Tabs.Screen
        name="messages"
        options={{
          title: t('nav.messages'),
          tabBarBadgeStyle: { backgroundColor: colors.emerald[600], color: colors.white },
          tabBarBadge: badgeLabel(unread.data?.unread ?? 0),
          tabBarAccessibilityLabel: unread.data?.unread ? `${t('nav.messages')}, ${t('messages.unread', { count: unread.data.unread })}` : t('nav.messages'),
          tabBarIcon: ({ color }) => <MessageSquare color={color} size={iconSize} />,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: t('nav.profile'),
          tabBarIcon: ({ color }) => <User color={color} size={iconSize} />,
        }}
      />
    </Tabs>
  );
}
