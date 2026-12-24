import type { ProductDetail } from '@keyif/api-client';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';
import { dimensions } from './detail';

type Piece = ProductDetail['bundleMembers'][number];

/** One line per product in the set's order; a product placed several times is counted (`apps/web/src/catalog/setContents.ts`). */
export function setContents(members: readonly Piece[]): { product: Piece['product']; count: number }[] {
  const lines = new Map<string, { product: Piece['product']; count: number }>();
  for (const { product } of members) {
    const line = lines.get(product.id);
    if (line) line.count += 1;
    else lines.set(product.id, { product, count: 1 });
  }
  return [...lines.values()];
}

/** OC-43 3b: what a set holds, as on the web page; a tap opens the piece. Pieces that are not public are counted, not described. */
export function SetContents({ product }: { product: Pick<ProductDetail, 'isBundle' | 'bundleItemCount' | 'bundleMembers'> }) {
  const { t, i18n } = useTranslation();
  if (!product.isBundle) return null;
  // An API from before the count was published sends the pieces only.
  const total = (product.bundleItemCount as number | undefined) ?? product.bundleMembers.length;
  if (total === 0) return null;
  const hidden = total - product.bundleMembers.length;
  return <View testID="set-contents" style={{ gap: spacing[2] }}>
    <Text style={{ fontWeight: typography.weights.semibold, color: colors.ink[950] }}>{t('catalog.bundleContents', { count: total })}</Text>
    {setContents(product.bundleMembers).map(({ product: piece, count }) => {
      const name = count > 1 ? `${count} × ${piece.name}` : piece.name;
      const size = dimensions(piece, i18n.language);
      return <Pressable
        key={piece.id}
        testID={`set-piece-${piece.slug}`}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${size}`}
        onPress={() => router.push({ pathname: '/product/[slug]', params: { slug: piece.slug } })}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[3], padding: spacing[2], borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.card }}
      >
        <View style={{ width: 48, height: 48, borderRadius: radii.sm, backgroundColor: colors.ink[100], overflow: 'hidden' }}>{!!piece.thumbnailUrl && <Image source={{ uri: piece.thumbnailUrl }} contentFit="cover" accessible={false} style={{ width: 48, height: 48 }} />}</View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: colors.ink[950], fontWeight: typography.weights.medium }}>{name}</Text>
          <Text style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{size}</Text>
        </View>
      </Pressable>;
    })}
    {hidden > 0 && <Text testID="set-hidden-pieces" style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('catalog.bundleHidden', { count: hidden })}</Text>}
  </View>;
}
