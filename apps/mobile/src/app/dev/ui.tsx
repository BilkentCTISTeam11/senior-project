import { Compass, Heart, User } from 'lucide-react-native';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../../theme';
import { AppBar, BrandMark, Button, Card, Chip, ChipRow, EmptyState, Field, IconButton, ListGroup, ListRow, Screen, Spinner, toast } from '../../ui';

export default function UiGallery() {
  const { t } = useTranslation();
  if (!__DEV__) return null;
  return <Screen scroll><AppBar title={t('mobile.uiGallery')} back safeArea={false} />
    <View style={{ gap: spacing[4], paddingBottom: spacing[8] }}>
      <BrandMark />
      <Button variant="secondary" testID="dev-multiroom-link" onPress={() => router.push('/dev/multiroom')}>{t('dev.multiroom.open')}</Button>
      <Text style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{t('mobile.uiGallery')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
        <Button onPress={() => toast.show(t('mobile.galleryToast'))}>{t('mobile.galleryAction')}</Button>
        <Button variant="secondary" onPress={() => toast.show(t('mobile.galleryToast'))}>{t('common.save')}</Button>
        <Button variant="ghost" onPress={() => toast.show(t('mobile.galleryToast'))}>{t('common.cancel')}</Button>
        <Button variant="danger" onPress={() => toast.show(t('mobile.galleryToast'))}>{t('common.close')}</Button>
        <Button size="sm" onPress={() => toast.show(t('mobile.galleryToast'))}>{t('common.nextItem')}</Button>
        <Button size="lg" onPress={() => toast.show(t('mobile.galleryToast'))}>{t('common.previous')}</Button>
        <Button disabled>{t('common.save')}</Button><Button loading>{t('common.loading')}</Button>
      </View>
      <Button block onPress={() => toast.show(t('mobile.galleryToast'))}>{t('mobile.galleryAction')}</Button>
      <IconButton accessibilityLabel={t('nav.favorites')} icon={<Heart color={colors.emerald[600]} />} onPress={() => toast.show(t('mobile.galleryToast'))} />
      <Field label={t('fields.email')} hint={t('mobile.galleryHint')} placeholder={t('fields.email')} />
      <Field label={t('fields.password')} secureTextEntry error={t('mobile.galleryError')} />
      <ChipRow><Chip active onPress={() => toast.show(t('mobile.galleryToast'))}>{t('nav.discover')}</Chip><Chip onPress={() => toast.show(t('mobile.galleryToast'))}>{t('nav.rooms')}</Chip></ChipRow>
      <Card><Text style={{ color: colors.ink[950] }}>{t('mobile.galleryHint')}</Text></Card>
      <ListGroup><ListRow title={t('nav.profile')} icon={<User color={colors.emerald[600]} size={20} />} onPress={() => toast.show(t('mobile.galleryToast'))} /><ListRow title={t('nav.rooms')} meta={t('common.comingSoon')} plain /></ListGroup>
      <Spinner />
      <View style={{ minHeight: 180 }}><EmptyState icon={<Compass color={colors.emerald[600]} />} title={t('mobile.galleryEmpty')} body={t('mobile.sectionComing')} /></View>
    </View>
  </Screen>;
}
