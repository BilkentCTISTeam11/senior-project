import { router, useLocalSearchParams } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { safeReturnTo } from '../../../auth/returnTo';
import { colors, spacing, typography } from '../../../theme';
import { AppBar, Button, Card, Screen } from '../../../ui';

export default function RegisterChoice() {
  const { t } = useTranslation();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const params = { returnTo: safeReturnTo(returnTo) };
  return <Screen scroll padded={false}><AppBar title={t('register.chooseTitle')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('register.choose')}</Text>
      {(['user', 'vendor'] as const).map((kind) => <Pressable key={kind} testID={`register-choice-${kind}`}
        accessibilityRole="button" accessibilityLabel={t(`register.${kind}.title`)} accessibilityHint={t(`register.${kind}.body`)}
        onPress={() => router.push({ pathname: `/auth/register/${kind}`, params })} style={{ minHeight: 44 }}>
        <Card style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
          <View style={{ flex: 1, gap: spacing[2] }}>
            <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t(`register.${kind}.title`)}</Text>
            <Text numberOfLines={1} style={{ color: colors.ink[700] }}>{t(`register.${kind}.body`)}</Text>
          </View>
          <ChevronRight size={20} color={colors.ink[300]} accessible={false} />
        </Card>
      </Pressable>)}
      <Button block variant="ghost" onPress={() => router.push({ pathname: '/auth/login', params })}>{`${t('register.haveAccount')} ${t('auth.signIn')}`}</Button>
    </View>
  </Screen>;
}
