import { router } from 'expo-router';
import { Platform, RefreshControl, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useUnreadCount } from '../messaging/messaging.api';
import { vendorTools } from '../panel/tools';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, ListGroup, ListRow, Screen, Spinner } from '../ui';
import { useVendorMe } from './vendor.api';
import { getObjectCaptureSupport } from '../objectCapture/objectCapture';
import { VendorModelsCard } from '../objectCapture/VendorModelsCard';
import { canScanVendorProduct } from '../objectCapture/model';
import { guidedCaptureBuild } from '../objectCapture/depthCapture';
import { libraryEntryWording, libraryOnlyEntry, photoEntryShown } from '../objectCapture/libraryPhotos';

export function VendorOverview() {
  const { t, i18n } = useTranslation();
  const query = useVendorMe();
  const unread = useUnreadCount();
  const v = query.data;
  const panel = (path: string) => router.push({ pathname: '/vendor-panel', params: { path } });
  const refresh = () => { void query.refetch(); void unread.refetch(); };
  // OC-28 §11.7: on a phone with only the library path, the library entry's title and hint (held until the owner reads them).
  const libraryWording = libraryEntryWording(libraryOnlyEntry(v?.status));
  const entryTitle = libraryWording ? 'objectCapture.libraryEntry.title' : guidedCaptureBuild() === 'vendor' ? 'objectCapture.guided.vendorTitle' : 'objectCapture.guided.title';
  const entryHint = libraryWording ? 'objectCapture.libraryEntry.hint' : guidedCaptureBuild() === 'vendor' ? 'objectCapture.guided.vendorEntryHint' : 'objectCapture.guided.entryHint';
  return <Screen scroll padded={false} refreshControl={<RefreshControl refreshing={query.isRefetching || unread.isRefetching} onRefresh={refresh} />}>
    <AppBar title={t('roleShell.overview')} safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      {query.isPending && <Spinner />}
      {query.isError && !v && <View style={{ gap: spacing[2] }}><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={refresh}>{t('common.retry')}</Button></View>}
      {query.isError && !!v && <Button testID="vendor-refresh-error" size="sm" variant="ghost" onPress={refresh}>{t('vendorOverview.refreshError')}</Button>}
      {!!v && <>
        <View style={{ gap: spacing[1] }}><Text accessibilityRole="header" maxFontSizeMultiplier={1.6} style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{v.companyName}</Text><Text maxFontSizeMultiplier={1.6} style={{ color: colors.ink[700] }}>/{v.slug}</Text></View>
        <Card style={{ gap: spacing[3], borderWidth: 1, borderColor: v.status === 'APPROVED' ? colors.success : v.status === 'PENDING' ? colors.warning : colors.danger }}>
          <Text testID="vendor-status-banner" accessibilityRole="alert" maxFontSizeMultiplier={1.6} style={{ color: colors.ink[950] }}>{t(`vendorOverview.banner.${v.status}`)}</Text>
          {!!v.decisionReason && <Text maxFontSizeMultiplier={1.6}>{t('vendorOverview.reason')}: {v.decisionReason}</Text>}
          {!!v.decidedAt && <Text maxFontSizeMultiplier={1.6}>{t('vendorOverview.decidedAt')}: {new Date(v.decidedAt).toLocaleDateString(i18n.language)}</Text>}
          {v.status !== 'APPROVED' && <><Text accessibilityRole="header" maxFontSizeMultiplier={1.6} style={{ fontWeight: typography.weights.semibold }}>{t('vendorOverview.nextSteps.title')}</Text><Text maxFontSizeMultiplier={1.6}>{t(`vendorOverview.nextSteps.${v.status}`)}</Text></>}
          {v.memberRole === 'OWNER' && v.status === 'PENDING' && <Button testID="vendor-documents" variant="secondary" onPress={() => panel('/vendor')}>{t('vendorOverview.documents')}</Button>}
          {v.memberRole === 'OWNER' && (v.status === 'REJECTED' || v.status === 'SUSPENDED') && <Button testID="vendor-appeal" variant="secondary" onPress={() => panel('/vendor/appeal')}>{t('vendorOverview.banner.appeal')}</Button>}
        </Card>
        {/* OC-37: running and recent models from photos, across all products (held until the owner reads its sentences). */}
        <VendorModelsCard approved={v.status === 'APPROVED'} />
        {canScanVendorProduct(Platform.OS, Platform.OS === 'ios' ? getObjectCaptureSupport() : 'unsupported', v.status) && <Card style={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={1.6} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.flow.title')}</Text>
          <Text maxFontSizeMultiplier={1.6} style={{ color: colors.ink[700] }}>{t('objectCapture.flow.entryHint')}</Text>
          <Button accessibilityLabel={t('objectCapture.flow.title')} testID="scan-product-entry" onPress={() => router.push('/vendor-scan')}>{t('objectCapture.flow.title')}</Button>
        </Card>}
        {/* OC-12 S4R-5 / OC-15 P2 §8.2: the guided capture's own entry, for an approved vendor in the test build, or in the
            vendor build once its sentences are read (rule 29). */}
        {/* OC-28 §11: also on an iPhone without LiDAR, where the screen offers the library-only path. */}
        {photoEntryShown(v.status) && <Card style={{ gap: spacing[3] }}>
          {/* OC-15 P2 §9: the vendor build's own title and hint (R1, R2). */}
          <Text testID="guided-capture-entry-hint" maxFontSizeMultiplier={1.6} style={{ color: colors.ink[700] }}>{t(entryHint)}</Text>
          <Button variant="secondary" testID="guided-capture-entry" accessibilityLabel={t(entryTitle)}
            onPress={() => router.push('/vendor-scan/guided')}>{t(entryTitle)}</Button>
        </Card>}
        <Card style={{ gap: spacing[3] }}>
          <Text maxFontSizeMultiplier={1.6} style={{ color: colors.ink[700] }}>{t('vendorOverview.home.activeListings')}</Text>
          <Text testID="vendor-active-listings" maxFontSizeMultiplier={1.6} style={{ fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{v.entitlements.activeListings.used} / {v.entitlements.activeListings.limit ?? '∞'}</Text>
          <Button testID="vendor-new-inquiries" variant="secondary" onPress={() => router.navigate('/(vendor)/inbox')}>{`${t('vendorOverview.home.newInquiries')}: ${unread.data?.unread ?? v._count.inquiries}`}</Button>
          {!v.entitlements.planHidden && <><Text maxFontSizeMultiplier={1.6} style={{ color: colors.ink[700] }}>{t('vendorOverview.home.plan')}</Text><Text testID="vendor-plan" maxFontSizeMultiplier={1.6} style={{ fontWeight: typography.weights.semibold }}>{t(`vendorOverview.planNames.${v.entitlements.plan.code}`, { defaultValue: v.entitlements.plan.name })}</Text></>}
          {/* S6-5: scan credits, shown while the plan grants them or credits are left (an applicant reads null). */}
          {!v.entitlements.planHidden && !!v.entitlements.scanCredits && (v.entitlements.scanCredits.monthly > 0 || v.entitlements.scanCredits.balance > 0) && <><Text maxFontSizeMultiplier={1.6} style={{ color: colors.ink[700] }}>{t('vendorOverview.home.scanCredits')}</Text><Text testID="vendor-scan-credits" maxFontSizeMultiplier={1.6} style={{ fontWeight: typography.weights.semibold }}>{t('vendorOverview.home.scanCreditsValue', { balance: v.entitlements.scanCredits.balance.toLocaleString(i18n.language), monthly: v.entitlements.scanCredits.monthly.toLocaleString(i18n.language) })}</Text></>}
        </Card>
      </>}
      <Text accessibilityRole="header" maxFontSizeMultiplier={1.6} style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('panel.webTools')}</Text>
      <ListGroup>{vendorTools.map((tool) => <ListRow key={tool.key} title={t(`panel.tools.${tool.key}`)} onPress={() => router.push({ pathname: '/vendor-panel', params: { path: tool.path, title: tool.key } })} />)}</ListGroup>
      <Button block onPress={() => panel('/vendor')}>{t('panel.openFull')}</Button>
    </View>
  </Screen>;
}
