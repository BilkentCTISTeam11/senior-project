import { MessageSquare } from 'lucide-react-native';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { GuestGate } from '../../auth/GuestGate';
import { colors, typography } from '../../theme';
import { EmptyState, Screen } from '../../ui';

const heading = { color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold } as const;
export default function MessagesScreen() {
  const { t } = useTranslation();
  const signedIn = useSession((state) => state.status === 'authenticated');
  if (!signedIn) return <GuestGate feature="messages" returnTo="/messages" />;
  return <Screen><Text accessibilityRole="header" style={heading}>{t('nav.messages')}</Text><EmptyState icon={<MessageSquare size={40} color={colors.emerald[600]} />} title={t('nav.messages')} body={t('mobile.sectionComing')} /></Screen>;
}
