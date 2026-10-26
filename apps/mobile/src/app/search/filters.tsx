import { unwrap, type ProductPage } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { client } from '../../api/client';
import { useCategories, type ProductFilters } from '../../catalog/catalog';
import { activeFilterCount, filtersFromParams, paramsFromFilters } from '../../catalog/searchState';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, Chip, ChipRow, Screen } from '../../ui';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <View style={{ gap: spacing[2] }}><Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[15], fontWeight: typography.weights.semibold }}>{title}</Text>{children}</View>;
}
const toggle = (values: string[] | undefined, value: string) => values?.includes(value) ? values.filter((item) => item !== value) : [...(values ?? []), value];

export default function SearchFilters() {
  const { t } = useTranslation();
  const params = useLocalSearchParams();
  const original = useMemo(() => filtersFromParams(params), [params]);
  const [draft, setDraft] = useState<ProductFilters>(original);
  const [debounced, setDebounced] = useState(draft);
  useEffect(() => { const timer = setTimeout(() => setDebounced(draft), 300); return () => clearTimeout(timer); }, [draft]);
  const categories = useCategories();
  const available = useQuery({ queryKey: ['search-facets', original.q], queryFn: () => unwrap<ProductPage>(client.GET('/api/v1/products', { params: { query: { q: original.q, page: 1, pageSize: 1 } } })) });
  const preview = useQuery({ queryKey: ['search-preview', debounced], queryFn: () => unwrap<ProductPage>(client.GET('/api/v1/products', { params: { query: { ...debounced, page: 1, pageSize: 1 } } })) });
  const facets = available.data?.facets;
  const set = (patch: Partial<ProductFilters>) => setDraft((value) => ({ ...value, ...patch }));
  const apply = () => router.replace({ pathname: '/search/results', params: paramsFromFilters(draft) });
  return <Screen padded={false}><AppBar title={t('search.filters')} back safeArea={false} /><ScrollView contentContainerStyle={{ paddingHorizontal: spacing.gutter, paddingBottom: spacing[8], gap: spacing[6] }}>
    <Button testID="reset-filters" variant="ghost" onPress={() => setDraft({ q: original.q, sort: original.sort })}>{t('mobile.resetFilters')}</Button>
    <Group title={t('search.f.category')}><ChipRow><Chip active={!draft.category} onPress={() => set({ category: undefined })}>{t('catalog.all')}</Chip>{categories.data?.flatMap((category) => [category, ...category.children]).map((category) => <Chip key={category.id} active={draft.category === category.slug} onPress={() => set({ category: draft.category === category.slug ? undefined : category.slug })}>{category.name}</Chip>)}</ChipRow></Group>
    <Group title={t('search.f.price')}><View style={{ flexDirection: 'row', gap: spacing[3] }}>{(['priceMin', 'priceMax'] as const).map((field) => <TextInput key={field} testID={field} keyboardType="numeric" value={draft[field] === undefined ? '' : String(draft[field])} onChangeText={(value) => set({ [field]: value && Number(value) >= 0 ? Number(value) : undefined })} placeholder={`${t(`search.f.${field}`)} (₺)`} accessibilityLabel={t(`search.f.${field}`)} style={{ flex: 1, minHeight: 48, paddingHorizontal: spacing[3], borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white, color: colors.ink[950] }} />)}</View></Group>
    {!!facets?.cities.length && <Group title={t('search.f.city')}><ChipRow><Chip active={!draft.city} onPress={() => set({ city: undefined })}>{t('catalog.all')}</Chip>{facets.cities.map((city) => <Chip key={city} active={draft.city === city} onPress={() => set({ city: draft.city === city ? undefined : city })}>{city}</Chip>)}</ChipRow></Group>}
    {(['colour', 'material', 'style'] as const).map((field) => { const values = facets?.[field === 'colour' ? 'colours' : field === 'material' ? 'materials' : 'styles'] ?? []; return !!values.length && <Group key={field} title={t(`search.f.${field}`)}><ChipRow>{values.map((value) => <Chip key={value} active={!!draft[field]?.includes(value)} onPress={() => set({ [field]: toggle(draft[field], value) })}>{value}</Chip>)}</ChipRow></Group>; })}
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}><Text style={{ color: colors.ink[950] }}>{t('search.f.has3d')}</Text><Switch testID="has3d-filter" accessibilityLabel={t('search.f.has3d')} value={!!draft.has3d} onValueChange={(value) => set({ has3d: value || undefined })} /></View>
  </ScrollView><View style={{ padding: spacing.gutter, borderTopWidth: 1, borderColor: colors.ink[200] }}><Button testID="apply-filters" block loading={preview.isFetching} onPress={apply}>{t('mobile.applyResults', { count: preview.data?.total ?? 0, filters: activeFilterCount(draft) })}</Button></View></Screen>;
}
