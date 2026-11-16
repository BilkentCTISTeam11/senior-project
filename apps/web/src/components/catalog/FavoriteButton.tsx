import { Heart } from 'lucide-react';
import { type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { usePrincipal } from '../../auth/auth.store';
import { useFavoriteIds, useToggleFavorite } from '../../catalog/favorites.api';
import { cn } from '../../lib/cn';
import { showToast } from '../ui/Toast';

function useFavoriteToggle(productId: string) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const navigate = useNavigate();
  const location = useLocation();
  const favoriteIds = useFavoriteIds();
  const toggle = useToggleFavorite();
  const favorited = favoriteIds.data?.includes(productId) ?? false;

  const onToggle = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!principal) {
      navigate('/login', { state: { returnTo: location.pathname + location.search } });
      return;
    }
    toggle.mutate({ productId, favorited });
    showToast(t(favorited ? 'favorites.removed' : 'favorites.added'));
  };

  return { favorited, onToggle };
}

/** Floating circular toggle for the product card image overlay. */
export function FavoriteIconButton({ productId, className, prominent }: { productId: string; className?: string; prominent?: boolean }) {
  const { t } = useTranslation();
  const { favorited, onToggle } = useFavoriteToggle(productId);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={favorited}
      aria-label={t(favorited ? 'catalog.removeFromFavorites' : 'catalog.addToFavorites')}
      title={t(favorited ? 'catalog.removeFromFavorites' : 'catalog.addToFavorites')}
      className={cn(
        'flex size-8 cursor-pointer items-center justify-center rounded-full bg-white/90 text-ink-700 shadow-sm backdrop-blur transition-colors hover:bg-white',
        favorited && 'text-copper-600',
        // Chat product cards: solid white disc with a hairline border and a firmer shadow so it reads on dark photos too;
        // the pseudo-element grows the hit area to 44 px without growing the disc.
        prominent &&
          'relative size-9 bg-white text-ink-950 shadow-[0_2px_8px_rgb(31_27_22/0.28)] after:absolute after:-inset-1 after:content-[""] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
        prominent && favorited && 'text-ai-bubble',
        className,
      )}
    >
      <Heart className={cn('size-4', favorited && 'fill-current')} aria-hidden />
    </button>
  );
}

/** Bordered icon button for the product detail page, next to the title. */
export function FavoriteToggleButton({ productId, className }: { productId: string; className?: string }) {
  const { t } = useTranslation();
  const { favorited, onToggle } = useFavoriteToggle(productId);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={favorited}
      aria-label={t(favorited ? 'catalog.removeFromFavorites' : 'catalog.addToFavorites')}
      title={t(favorited ? 'catalog.removeFromFavorites' : 'catalog.addToFavorites')}
      className={cn(
        'flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors',
        favorited
          ? 'border-copper-600 text-copper-600 hover:bg-copper-100/40'
          : 'border-ink-200 text-ink-700 hover:bg-ink-100',
        className,
      )}
    >
      <Heart className={cn('size-[18px]', favorited && 'fill-current')} aria-hidden />
    </button>
  );
}
