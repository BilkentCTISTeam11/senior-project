import { Sofa } from 'lucide-react-native';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { GuestGate } from '../../auth/GuestGate';
import { DevDesignList } from '../../editor/DevDesignList';
import { colors, spacing, typography } from '../../theme';
import { EmptyState, Screen } from '../../ui';

const heading = { color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold } as const;
export default function RoomsScreen() {
  const { t } = useTranslation();
  const signedIn = useSession((state) => state.status === 'authenticated');
  if (!signedIn) return <GuestGate feature="rooms" returnTo="/rooms" />;
  return <Screen scroll><View style={{ flexGrow: 1, gap: spacing[4] }}>
    <Text accessibilityRole="header" style={heading}>{t('nav.rooms')}</Text>
    {/* DEV ONLY (M0-05): temporary entry to the WebView editor; M3 replaces this screen. */}
    {__DEV__ && signedIn && <DevDesignList />}
    <EmptyState icon={<Sofa size={40} color={colors.emerald[600]} />} title={t('nav.rooms')} body={t('mobile.sectionComing')} />
  </View></Screen>;
}
