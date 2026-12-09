import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { usePrincipal } from '../../auth/auth.store';
import { Button } from '../ui/Button';

type Cart = { revision: number; lines: { productId: string; variantId: string | null; quantity: number }[] };

export function AddToCartButton({ productId, variantId, disabled }: {
  productId: string;
  variantId: string | null;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const navigate = useNavigate();
  const location = useLocation();
  const add = useMutation({
    mutationFn: async () => {
      const cart = await api<Cart>('/commerce/cart');
      const line = cart.lines.find((item) => item.productId === productId && item.variantId === variantId);
      await api('/commerce/cart/lines', {
        method: 'PUT',
        body: { productId, variantId: variantId ?? undefined, quantity: (line?.quantity ?? 0) + 1, revision: cart.revision },
      });
    },
  });

  if (principal && principal.role !== 'END_USER') return null;
  return (
    <div>
      <Button
        type="button"
        disabled={disabled || add.isPending}
        onClick={() => {
          if (principal) add.mutate();
          else navigate('/login', { state: { returnTo: location.pathname + location.search } });
        }}
      >
        {t('catalog.addToCart')}
      </Button>
      {add.isSuccess && <p className="mt-2 text-sm" role="status">{t('catalog.addedToCart')}</p>}
      {add.isError && <p className="mt-2 text-sm text-danger-600" role="alert">{t('catalog.addToCartError')}</p>}
    </div>
  );
}
