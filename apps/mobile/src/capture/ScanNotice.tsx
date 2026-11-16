import { useRef } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { consentText } from './detectorConsent';
import { Bullet } from './LegalText';
import { colors, spacing, typography } from '../theme';
import { Button, Card } from '../ui';
import { focusAccessibility } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';

/**
 * M9-3c (T4): the short notice before every detector-assisted scan. Not a consent: nothing is stored or sent. The photo line is
 * a condition of the draft ("[Fotoğraf izni varsa:]"): shown only when OBJECT_PHOTOS is current.
 */
/** `home`: the home scan's notice (its first line speaks of the scanned rooms, plural; M9-2). */
export function ScanNotice({ visible, photos, home = false, onContinue, onCancel }: { visible: boolean; photos: boolean; home?: boolean; onContinue: () => void; onCancel: () => void }) {
  const { t, i18n } = useTranslation();
  const heading = useRef<Text>(null);
  // `onShow` fires when the sheet is on screen: the right moment to move VoiceOver focus to its heading.
  const focusHeading = () => focusAccessibility(heading.current);
  // T4 is no package document: its draft marker follows the two package texts it summarises (it is shown only while both are current).
  const draft = consentText('DETECTOR')?.draft === true || consentText('OBJECT_PHOTOS')?.draft === true;
  const items = t(home ? 'consent.legal.homeNotice.items' : 'consent.legal.notice.items', { returnObjects: true }) as unknown as string[];
  const detector = `${t('consent.legal.notice.detectorOn')}${photos ? ` ${t('consent.legal.notice.photos')}` : ''}`;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel} onShow={focusHeading}>
      <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0008' }}>
       <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: spacing.gutter }}>
        <Card testID="scan-notice" style={{ gap: spacing[3] }}>
          {!i18n.language.startsWith('tr') && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[13] }}>{t('consent.turkishOnly')}</Text>}
          {draft && <Text testID="scan-notice-draft" accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger, fontSize: typography.sizes[13], fontWeight: typography.weights.semibold }}>{t('consent.legal.draft')}</Text>}
          <Text ref={heading} accessibilityRole="header" accessibilityLanguage="tr" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[17], fontWeight: typography.weights.semibold }}>
            {t('consent.legal.notice.title')}
          </Text>
          {[...items, detector].map((item, index) => (
            <Bullet key={index} language="tr">{item}</Bullet>
          ))}
          <Button testID="scan-notice-continue" onPress={onContinue}>{t('consent.understood')}</Button>
          <Button testID="scan-notice-cancel" variant="secondary" onPress={onCancel}>{t('common.cancel')}</Button>
        </Card>
       </ScrollView>
      </View>
    </Modal>
  );
}
