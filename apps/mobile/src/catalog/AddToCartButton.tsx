import { unwrap } from '@keyif/api-client';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';
import { client } from '../api/client';
import { requireAuth } from '../auth/requireAuth';
import { useSession } from '../auth/session';
import { Button } from '../ui';

export function AddToCartButton({ productId, slug, variantId, disabled }: {
  productId: string;
  slug: string;
  variantId: string | null;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const role = useSession((state) => state.principal?.role);
  const add = useMutation({
    mutationFn: async () => {
      const cart = await unwrap(client.GET('/api/v1/commerce/cart'));
      const line = cart.lines.find((item) => item.productId === productId && item.variantId === variantId);
      await unwrap(client.PUT('/api/v1/commerce/cart/lines', {
        body: { productId, variantId: variantId ?? undefined, quantity: (line?.quantity ?? 0) + 1, revision: cart.revision },
      }));
    },
  });

  if (role && role !== 'END_USER') return null;
  return <>
    <Button block disabled={disabled} loading={add.isPending} onPress={() => {
      if (requireAuth('cart', `/product/${slug}`)) add.mutate();
    }}>
      {t('catalog.addToCart')}
    </Button>
    {add.isSuccess && <Text accessibilityLiveRegion="polite">{t('catalog.addedToCart')}</Text>}
    {add.isError && <Text accessibilityRole="alert">{t('catalog.addToCartError')}</Text>}
  </>;
}
