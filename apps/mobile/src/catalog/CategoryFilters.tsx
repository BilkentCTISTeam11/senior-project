import type { Category } from '@keyif/api-client';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { spacing } from '../theme';
import { Chip, ChipRow } from '../ui';

function containsSlug(category: Category, slug: string): boolean {
  return category.slug === slug || category.children.some((child) => containsSlug(child, slug));
}

export function CategoryFilters({ categories, category, onChange }: {
  categories: Category[];
  category?: string;
  onChange: (category: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const roots = categories.filter((root) => root.productCount > 0);
  const selectedRoot = category ? roots.find((root) => containsSlug(root, category)) : undefined;
  const children = selectedRoot?.children.filter((child) => child.productCount > 0) ?? [];

  return <View style={{ gap: spacing[2] }}>
    <ChipRow>
      <Chip active={!category} onPress={() => onChange(undefined)}>{t('catalog.all')}</Chip>
      {roots.map((root) => <Chip key={root.id} active={selectedRoot?.id === root.id} onPress={() => onChange(category === root.slug ? undefined : root.slug)}>{root.name}</Chip>)}
    </ChipRow>
    {!!children.length && <ChipRow>
      {children.map((child) => <Chip key={child.id} active={category === child.slug} onPress={() => onChange(category === child.slug ? selectedRoot?.slug : child.slug)}>{child.name}</Chip>)}
    </ChipRow>}
  </View>;
}
