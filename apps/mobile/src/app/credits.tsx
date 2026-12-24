import { Link, router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { ChangeNote, CreditLink } from '../catalog/CreditLines';
import { DETECTOR_MODEL_CREDITS } from '../capture/detectorCredits';
import { CREDIT_SOURCES, CREDITS_PAGE_SIZE, isHttpUrl, useCatalogCredits, type CreditSource } from '../catalog/credits';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Chip, ChipRow, EmptyState, Screen, Spinner } from '../ui';

type Source = CreditSource;

/** CV2-05g: global, read-only licences and credits. Public: guests see it too. No editing controls. */
export default function CreditsScreen() {
  const { t } = useTranslation();
  const [source, setSource] = useState<Source | undefined>(undefined);
  const [page, setPage] = useState(1);
  const credits = useCatalogCredits({ source, page });
  const data = credits.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / CREDITS_PAGE_SIZE)) : 1;
  const pick = (next: Source | undefined) => { setSource(next); setPage(1); };
  const small = { color: colors.ink[700], fontSize: typography.sizes[14] };
  return <Screen padded={false}><AppBar title={t('credits.title')} back onBack={() => { if (router.canGoBack()) router.back(); else router.replace('/(tabs)/profile'); }} safeArea={false} />
    {credits.isPending ? <Spinner /> : credits.isError || !data ? <EmptyState title={t('common.error')} body={t('credits.error')} action={<Button onPress={() => { void credits.refetch(); }}>{t('common.retry')}</Button>} />
      : <ScrollView testID="credits-screen" contentContainerStyle={{ padding: spacing.gutter, gap: spacing[4], paddingBottom: spacing[12] }}>
        <Text style={small}>{t('credits.intro')}</Text>
        <View testID="credits-detector" style={{ gap: spacing[2] }}>
          <Text accessibilityRole="header" style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('credits.detectorTitle')}</Text>
          <Text style={small}>{t('credits.detectorIntro')}</Text>
          {DETECTOR_MODEL_CREDITS.map((credit) => <Card key={credit.id} style={{ gap: spacing[1] }}>
            <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{credit.author}</Text>
            <Text style={small}>{t(credit.id === 'yolox' ? 'credits.detectorYolox' : 'credits.detectorCoco')} · <CreditLink href={credit.licenceUrl} context={credit.author}>{credit.licenceName}</CreditLink></Text>
          </Card>)}
        </View>
        <Text accessibilityRole="header" style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('credits.summary')}</Text>
        {data.groups.map((group) => <Card key={`${group.source}|${group.licenceId}|${group.licenceUrl}`} style={{ gap: spacing[1] }}>
          <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t(`credits.sources.${group.source}`)}</Text>
          <Text style={small}>{group.attribution} · <CreditLink href={group.licenceUrl}>{group.licenceName}</CreditLink></Text>
          {group.source === 'abo' && <Text style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('credits.aboBuilders')}</Text>}
          <Text style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('credits.products', { count: group.productCount })}</Text>
        </Card>)}
        {!!data.textureGroups?.length && <View testID="credits-texture-groups" style={{ gap: spacing[2] }}>
          <Text accessibilityRole="header" style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('credits.texturesTitle')}</Text>
          {data.textureGroups.map((group) => <Card key={`${group.source}|${group.licenceId}`} style={{ gap: spacing[1] }}>
            <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t(`credits.textureSources.${group.source}`)}</Text>
            <Text style={small}>{group.attribution} · <CreditLink href={group.licenceUrl}>{group.licenceName}</CreditLink></Text>
            <Text style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('credits.products', { count: group.productCount })}</Text>
          </Card>)}
        </View>}
        <Text accessibilityRole="header" style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('credits.listTitle')}</Text>
        <ChipRow><Chip active={!source} onPress={() => pick(undefined)}>{t('credits.filterAll')}</Chip>{CREDIT_SOURCES.map((item) => <Chip key={item} active={source === item} onPress={() => pick(item)}>{t(`credits.sources.${item}`)}</Chip>)}</ChipRow>
        {data.items.length === 0 ? <Text style={small}>{t('credits.empty')}</Text> : data.items.map((item, index) => <Card key={`${index}|${item.productSlug}`} style={{ gap: spacing[1] }}>
          <Link href={{ pathname: '/product/[slug]', params: { slug: item.productSlug } }} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{item.productName}</Link>
          <Text style={small}>{item.author} · <CreditLink href={item.licenceUrl} context={item.productName}>{item.licenceName}</CreditLink> · <ChangeNote changes={item.changes} />{isHttpUrl(item.sourceUrl) && <> · <CreditLink href={item.sourceUrl} context={item.productName}>{t('credits.source')}</CreditLink></>}</Text>
          {!!item.generator && <Text style={{ ...small, fontSize: typography.sizes[12] }}>{t('credits.generatedWith', { name: item.generator.name })}{isHttpUrl(item.generator.termsUrl) && <> · <CreditLink href={item.generator.termsUrl} context={item.productName}>{t('credits.generatorTerms')}</CreditLink></>}</Text>}
          {!!item.photo && <Text style={{ ...small, fontSize: typography.sizes[12] }}>{t('credits.sourcePhoto')}: {item.photo.author} · <CreditLink href={item.photo.licenceUrl} context={item.productName}>{item.photo.licenceName}</CreditLink>{isHttpUrl(item.photo.sourceUrl) && <> · <CreditLink href={item.photo.sourceUrl} context={item.productName}>{t('credits.source')}</CreditLink></>}</Text>}
        </Card>)}
        {pages > 1 && <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing[3] }}>
          <Button testID="credits-prev" size="sm" variant="secondary" disabled={page <= 1} onPress={() => setPage(page - 1)}>{t('common.previous')}</Button>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('credits.pageOf', { page, pages })}</Text>
          <Button testID="credits-next" size="sm" variant="secondary" disabled={page >= pages} onPress={() => setPage(page + 1)}>{t('common.nextItem')}</Button>
        </View>}
      </ScrollView>}
  </Screen>;
}
