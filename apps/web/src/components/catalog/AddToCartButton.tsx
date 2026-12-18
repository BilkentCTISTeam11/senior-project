import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { buyerRequest } from '../../commerce/buyer-commerce';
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
      if (principal?.role !== 'END_USER') return;
      const cart = await buyerRequest<Cart>(principal.id, '/commerce/cart');
      const line = cart.lines.find((item) => item.productId === productId && item.variantId === variantId);
      await buyerRequest(principal.id, '/commerce/cart/lines', {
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
      {add.isSuccess && <div className="mt-2 flex flex-wrap gap-2 text-sm">
        <p role="status">{t('catalog.addedToCart')}</p>
        <Link to="/cart" className="font-semibold underline">{t('commerce.buyer.viewCart')}</Link>
      </div>}
      {add.isError && <p className="mt-2 text-sm text-danger-600" role="alert">{t('catalog.addToCartError')}</p>}
    </div>
  );
}
