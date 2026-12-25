import { Box, ChevronLeft, ChevronRight, ExternalLink, MapPin, Sofa, Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { formatDims, formatPrice, offerPriceFormat, priceUnitSuffix, useProduct } from '../catalog/catalog.api';
import { FavoriteToggleButton } from '../components/catalog/FavoriteButton';
import { AddToCartButton } from '../components/catalog/AddToCartButton';
import { DisplayOnlyBadge } from '../components/catalog/DisplayOnlyBadge';
import { IndicativeBadge } from '../components/catalog/IndicativeBadge';
import { SetSaving } from '../components/catalog/SetSaving';
import { ProductBreadcrumb } from '../components/catalog/ProductBreadcrumb';
import { ProductMiniHeader } from '../components/catalog/ProductMiniHeader';
import { ProductRatingLink } from '../components/catalog/ProductRatingLink';
import { goToProductReviews, PRODUCT_REVIEWS_ID } from '../components/catalog/reviewsJump';
import { MediaViewer } from '../components/catalog/MediaViewer';
import { ProductCreditsSection, ProductTextureLine } from '../components/catalog/CreditLines';
import { FamilyPicker } from '../components/catalog/FamilyPicker';
import { ModelViewer } from '../components/catalog/ModelViewer';
import { viewerTierUrls } from '../components/catalog/modelTier';
import { ProductGrid } from '../components/catalog/ProductCard';
import { ReviewsSection } from '../components/catalog/ReviewsSection';
import { Button } from '../components/ui/Button';
import { Chip } from '../components/ui/Chip';
import { setContents } from '../catalog/setContents';
import { familyIsEffective, familyPickerHidden } from '../catalog/family';
import { cityWithStores, locationForCity } from '../geo/locationForCity';
import { useLocationStore } from '../geo/location.store';
import { SampleButton } from '../projects/SampleButton';
import { RECESS_FLAT_CEILING_ALLOWANCE } from '@keyif/scene-engine';
import { registerMobileActionBar } from '../assistant/launcherLayout';
import { cn } from '../lib/cn';
import { useWheelSwipe } from '../lib/useWheelSwipe';

/** Previous/next photo arrows over the main photo: shown on hover, always on touch screens (same as ProductCard). */
const photoArrow =
  'absolute top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-ink-950 shadow-sm opacity-0 transition-opacity hover:bg-white focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100';

/**
 * Screen 05 — Product detail [FR-CAT-03/10 · FR-VND-05/06 · FR-MSG-01 · FR-MAP-03]; the main
 * photograph opens the screen-25 media viewer. AR placement (FR-MOB-08) is mobile-only and
 * therefore absent on web (NFR-USE-07).
 */
export function ProductPage() {
  const { t } = useTranslation();
  const { slug } = useParams();
  const navigate = useNavigate();
  const chosenCity = useLocationStore((state) => state.city);
  const product = useProduct(slug);
  // CV2-17: a former slug answers with the product's canonical slug; the address bar then shows the canonical one (history replaced).
  const canonicalSlug = product.isPlaceholderData ? undefined : product.data?.slug;
  useEffect(() => {
    if (slug && canonicalSlug && canonicalSlug !== slug)
      void navigate(`/p/${canonicalSlug}`, { replace: true });
  }, [slug, canonicalSlug, navigate]);
  const [imageIndex, setImageIndex] = useState(0);
  const [variantId, setVariantId] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  // CV2-05v-3a: choosing a family option swaps the slug under this same component, so the per-product view state
  // (gallery position, tint choice, open viewers) is reset whenever the shown product changes.
  const shownSlug = product.data?.slug;
  const [seenSlug, setSeenSlug] = useState(shownSlug);
  if (shownSlug !== seenSlug) {
    setSeenSlug(shownSlug);
    setImageIndex(0);
    setVariantId(null);
    setViewerOpen(false);
    setModelOpen(false);
  }
  // Main photo: arrows and a two-finger touchpad swipe step through the photos, wrapping around.
  const photoCount = product.data?.images.length ?? 0;
  const stepImage = (delta: number) =>
    setImageIndex((i) => (photoCount > 1 ? (i + delta + photoCount) % photoCount : i));
  const [gallery, setGallery] = useState<HTMLDivElement | null>(null);
  useWheelSwipe(gallery, stepImage);
  const [titleBlock, setTitleBlock] = useState<HTMLDivElement | null>(null);
  // A link from elsewhere (the mobile app) lands on the reviews: the section only exists once the product has loaded.
  const { hash } = useLocation();
  const loaded = Boolean(product.data);
  useEffect(() => {
    if (loaded && hash === `#${PRODUCT_REVIEWS_ID}`) goToProductReviews();
  }, [loaded, hash]);

  if (product.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (product.isError || !product.data)
    return <p className="text-danger-600">{t('catalog.notFound')}</p>;
  const p = product.data;
  const variant = p.variants.find((v) => v.id === variantId) ?? null;
  const price = p.price + (variant?.priceDelta ?? 0);
  const image = p.images[imageIndex] ?? p.images[0];
  // The store in the user's chosen city when the vendor has one there (LOC-03), else its first store.
  const mappableLocations = p.vendor.locations.filter(
    (location) => location.latitude !== null && location.longitude !== null,
  );
  const primaryLocation = locationForCity(mappableLocations, chosenCity);
  const matchedMapCity = cityWithStores(
    chosenCity,
    mappableLocations.map((location) => location.city),
  );
  const matchedMapLocation = matchedMapCity
    ? locationForCity(mappableLocations, matchedMapCity)
    : undefined;
  const mapHref = `/map?vendor=${encodeURIComponent(p.vendor.slug)}${matchedMapLocation ? `&location=${encodeURIComponent(matchedMapLocation.id)}` : ''}`;
  // F15: a vendor nobody serves (inquiry switched off) gets no contact action.
  // S5: a display product is never inquired about (the API answers 409 PRODUCT_DISPLAY_ONLY), so both ask buttons go.
  const canInquire = !p.displayOnly && p.vendor.contactPrefs?.inquiry !== false;
  // CV2-16b1a: a surface finish (paint) is applied to a wall in the editor, never placed in a room as an object.
  const canPlace = p.kind !== 'SURFACE';
  // A set may hold pieces that are not on sale now: they are counted and said so, not described.
  const setCount = p.bundleItemCount ?? p.bundleMembers.length;
  const hiddenPieces = setCount - p.bundleMembers.length;
  const configureHref = p.modular
    ? `/configure/${encodeURIComponent(p.modular.slug)}?from=${encodeURIComponent(p.id)}`
    : null;
  const family = p.family && familyIsEffective(p.family) ? p.family : null;
  // CV2-04g S4: a spot family's size is chosen in the editor, so the page shows the product it was opened for, no picker.
  const sizeInEditor = family !== null && familyPickerHidden(family);
  // A recessed spot deeper than a flat ceiling allows (Family B) can only go under a dropped ceiling.
  const needsDrop =
    p.categorySlug === 'spot' &&
    p.currentValidatedAsset?.recessShape === 'CIRCLE' &&
    (p.resolvedRecessDepth ?? 0) > RECESS_FLAT_CEILING_ALLOWANCE + 1e-7;
  const placeable = canPlace && Boolean(p.asset || p.isBundle);
  // The previous product stays on screen (marked busy) while a chosen sibling loads.
  const switching = product.isPlaceholderData || (slug !== undefined && slug !== p.slug);

  return (
    <article
      className={cn(configureHref ? 'pb-48' : 'pb-28', 'md:pb-8')}
      aria-busy={switching || undefined}
    >
      <ProductBreadcrumb name={p.name} category={p.category} />
      <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] md:gap-8">
        {/* md+: the photos stay while the longer text column scrolls; 129px clears the app and slim headers. On windows
            tall enough only, and the width is capped so the whole photo (and its thumbnails) fits under them. */}
        <div className="md:self-start [@media(min-width:768px)_and_(min-height:600px)]:sticky [@media(min-width:768px)_and_(min-height:600px)]:top-[129px]">
          <div className="mx-auto w-full [@media(min-width:768px)_and_(min-height:600px)]:max-w-[calc((100dvh-13rem)*16/11)]">
            <div
              ref={setGallery}
              className="group relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-ink-100 md:aspect-[16/11]"
            >
              <button
                type="button"
                onClick={() => image && setViewerOpen(true)}
                aria-label={t('catalog.openMedia')}
                className="block size-full"
              >
                {image ? (
                  <img src={image.url} alt={p.name} className="size-full object-cover" />
                ) : (
                  <div className="flex size-full items-center justify-center text-ink-500">
                    {t('catalog.noPhoto')}
                  </div>
                )}
              </button>
              {p.images.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => stepImage(-1)}
                    aria-label={t('common.previous')}
                    data-testid="product-photo-prev"
                    className={cn(photoArrow, 'left-3')}
                  >
                    <ChevronLeft className="size-5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => stepImage(1)}
                    aria-label={t('common.nextItem')}
                    data-testid="product-photo-next"
                    className={cn(photoArrow, 'right-3')}
                  >
                    <ChevronRight className="size-5" aria-hidden />
                  </button>
                </>
              )}
              {p.asset?.glbUrl && (
                <button
                  type="button"
                  onClick={() => setModelOpen(true)}
                  className="absolute right-3 top-3 flex items-center gap-1 rounded-md bg-ink-950/80 px-2 py-1 text-xs font-semibold text-ink-50 hover:bg-ink-900"
                >
                  <Box className="size-3.5" aria-hidden /> {t('catalog.has3d')}
                </button>
              )}
            </div>
            {p.images.length > 1 && (
              <div className="mt-3 flex gap-2 overflow-x-auto">
                {p.images.map((img, i) => (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() => setImageIndex(i)}
                    aria-label={`${i + 1} / ${p.images.length}`}
                    aria-current={i === imageIndex}
                    className={cn(
                      'size-10 shrink-0 overflow-hidden rounded-lg ring-2',
                      i === imageIndex ? 'ring-emerald-500' : 'ring-transparent',
                    )}
                  >
                    <img src={img.url} alt="" className="size-full object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="space-y-4">
          <div ref={setTitleBlock}>
            <div className="flex items-start justify-between gap-3">
              <h1 className="text-2xl font-semibold tracking-tight">{p.name}</h1>
              <FavoriteToggleButton productId={p.id} />
            </div>
            <ProductRatingLink average={p.averageScore} count={p.reviewCount} />
            <p className="mt-2 text-lg font-semibold" data-testid="product-price">
              {offerPriceFormat(p)(price)}
              {p.kind === 'SURFACE' && priceUnitSuffix(p.surface?.priceUnit)}
              {p.displayOnly ? <DisplayOnlyBadge /> : p.priceIndicative && <IndicativeBadge />}
            </p>
            <SetSaving product={p} className="mt-1 text-sm" />
            <p className="mt-1 text-xs text-ink-500">
              {formatDims(p)} · {t('catalog.anchor')}: {t(`catalog.anchors.${p.anchorType}`)}
              {needsDrop && (
                <span data-testid="needs-drop">
                  {' · '}
                  {t('catalog.family.needsDrop')}
                </span>
              )}
            </p>
            {p.kind === 'SURFACE' && p.surface?.priceUnit === 'M2' && (
              <ProductTextureLine slug={p.slug} />
            )}
          </div>

          {sizeInEditor && (
            <p className="text-sm text-ink-600" data-testid="family-size-in-editor">
              {t('catalog.family.sizeInEditor')}
            </p>
          )}

          {family && !sizeInEditor && (
            <FamilyPicker
              family={family}
              selectedId={p.id}
              busy={switching}
              onSelect={(member) => navigate(`/p/${member.slug}`, { replace: true })}
            />
          )}

          {p.variants.length > 0 && (
            <div>
              <div className="flex flex-wrap gap-2">
                <Chip active={variantId === null} onClick={() => setVariantId(null)}>
                  {t('catalog.standard')}
                </Chip>
                {p.variants.map((v) => (
                  <Chip key={v.id} active={variantId === v.id} onClick={() => setVariantId(v.id)}>
                    {v.type === 'COLOUR' && (
                      <span
                        className="mr-1.5 inline-block size-3 rounded-full border border-ink-300"
                        style={{ background: v.value }}
                        aria-hidden
                      />
                    )}
                    {v.name}
                    {v.priceDelta !== 0 && (
                      <span className="ml-1 text-xs opacity-80">
                        {v.priceDelta > 0 ? '+' : ''}
                        {formatPrice(v.priceDelta, p.currency)}
                      </span>
                    )}
                  </Chip>
                ))}
              </div>
              <p className="mt-1 text-xs text-ink-500">{t('catalog.variantsNote')}</p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-base font-semibold text-ink-700">
              {p.vendor.companyName.slice(0, 1)}
            </div>
            <div className="min-w-0 flex-[999_1_12rem] break-words">
              <Link
                to={`/v/${p.vendor.slug}`}
                className="block text-sm font-semibold hover:underline"
              >
                {p.vendor.companyName}
              </Link>
              <p className="text-xs text-ink-500">
                {primaryLocation?.city}
                {p.vendor.ratingCount > 0 && (
                  <>
                    {' · '}
                    <Star className="inline size-3 -translate-y-px" aria-hidden />{' '}
                    {p.vendor.averageRating.toFixed(1)} ({p.vendor.ratingCount})
                  </>
                )}
              </p>
            </div>
            <Link
              to={mapHref}
              className="inline-flex h-11 flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-ink-200 bg-white px-3 md:h-9 text-sm font-semibold text-ink-950 hover:bg-ink-100"
            >
              <MapPin className="size-4" aria-hidden />
              {t('map.viewStores')}
            </Link>
          </div>

          <p className="whitespace-pre-line text-sm text-ink-700">{p.description || '—'}</p>

          {p.isBundle && setCount > 0 && (
            <div>
              <p className="mb-2 text-xs font-medium text-ink-500">
                {t('catalog.bundleContents', { count: setCount })}
              </p>
              <ul className="space-y-2">
                {setContents(p.bundleMembers).map(({ member, count }) => (
                  <li
                    key={member.product.id}
                    className="flex items-center gap-3 rounded-xl border border-ink-200 p-2"
                  >
                    <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-ink-100">
                      {member.product.thumbnailUrl && (
                        <img
                          src={member.product.thumbnailUrl}
                          alt=""
                          className="size-full object-cover"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{count > 1 ? `${count} × ${member.product.name}` : member.product.name}</p>
                      <p className="text-xs text-ink-500">
                        {Math.round(member.product.width * 100)}×
                        {Math.round(member.product.depth * 100)}×
                        {Math.round(member.product.height * 100)} cm
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
              {hiddenPieces > 0 && (
                <p className="mt-2 text-xs text-ink-500" data-testid="set-hidden-pieces">
                  {t('catalog.bundleHidden', { count: hiddenPieces })}
                </p>
              )}
            </div>
          )}

          {p.modular && configureHref && (
            <div
              className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3"
              data-testid="product-modular-block"
            >
              <Sofa className="size-5 shrink-0 text-emerald-700" aria-hidden />
              <p className="min-w-0 flex-1 text-sm text-ink-800">
                <Trans
                  i18nKey="catalog.modularPart"
                  values={{ name: p.modular.name }}
                  components={{ b: <strong /> }}
                />
              </p>
              <Button
                size="sm"
                className="h-11 min-w-11 shrink-0 rounded-lg"
                disabled={switching}
                data-testid="product-configure"
                onClick={() => navigate(configureHref)}
              >
                {t('catalog.configure')}
              </Button>
            </div>
          )}

          <div
            className={cn(
              'hidden gap-3',
              (canPlace || canInquire) && 'md:grid',
              canPlace && canInquire ? 'md:grid-cols-2' : 'md:grid-cols-1',
            )}
          >
            {canPlace && (
              <Button
                size="sm"
                className="h-10 rounded-lg"
                disabled={switching || (!p.asset && !p.isBundle)}
                title={p.asset || p.isBundle ? undefined : t('catalog.no3dCannotPlace')}
                onClick={() => navigate('/rooms', { state: { placeProductId: p.id } })}
              >
                {t('catalog.placeInRoom')}
              </Button>
            )}
            {canInquire && (
              <Button
                size="sm"
                variant="secondary"
                className="h-10 rounded-lg"
                disabled={switching}
                data-testid="ask-vendor"
                onClick={() => navigate(`/messages/new?product=${p.slug}`)}
              >
                {t('catalog.askVendor')}
              </Button>
            )}
          </div>

          {p.offersSamples && (
            <SampleButton key={p.id} product={p} variant={variant} disabled={switching} />
          )}

          {p.commerceAvailable && !p.displayOnly && (
            <div className="space-y-2">
              {p.commerceFulfillmentMode === 'MADE_TO_ORDER' && <p className="text-sm">{t('commerce.madeToOrder')}</p>}
              <AddToCartButton
                key={`${p.id}:${variantId ?? ''}`}
                productId={p.id}
                variantId={variantId}
                disabled={switching || (p.variants.length > 0 && !(variantId && p.commerceVariantIds?.includes(variantId)))}
              />
            </div>
          )}

          {(p.materials.length > 0 || p.colours.length > 0) && (
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {p.materials.length > 0 && (
                <div>
                  <dt className="text-xs text-ink-500">{t('catalog.materials')}</dt>
                  <dd>{p.materials.join(', ')}</dd>
                </div>
              )}
              {p.colours.length > 0 && (
                <div>
                  <dt className="text-xs text-ink-500">{t('catalog.colours')}</dt>
                  <dd>{p.colours.join(', ')}</dd>
                </div>
              )}
            </dl>
          )}

          {/* S5: no vendor-site link for a display product (it is not for sale anywhere). */}
          {p.externalUrl && !p.displayOnly && (
            <a
              href={p.externalUrl}
              data-testid="vendor-site"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm text-emerald-600 underline-offset-2 hover:underline"
            >
              <ExternalLink className="size-4" aria-hidden /> {t('catalog.vendorSite')}
            </a>
          )}
          <ProductCreditsSection slug={p.slug} />
        </div>
      </div>

      <ReviewsSection kind="product" refId={p.id} average={p.averageScore} count={p.reviewCount} />

      {p.otherFromVendor.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-4 font-semibold">
            {t('catalog.otherFromVendor', { vendor: p.vendor.companyName })}
          </h2>
          <ProductGrid products={p.otherFromVendor} />
        </section>
      )}

      {/* Phones: sticky action bar above the tab bar. */}
      {(canPlace || canInquire || configureHref) && (
        <div
          ref={registerMobileActionBar}
          data-mobile-action-bar
          className="fixed inset-x-0 bottom-16 z-10 border-t border-ink-200 bg-ink-50/95 p-3 backdrop-blur md:hidden"
        >
          {p.modular && configureHref && (
            <Button
              block
              className="mb-3 h-11"
              disabled={switching}
              data-testid="product-configure-bar"
              onClick={() => navigate(configureHref)}
            >
              {t('catalog.configure')}
            </Button>
          )}
          <div className="flex gap-3">
            {canPlace && (
              <Button
                block
                disabled={switching || (!p.asset && !p.isBundle)}
                title={p.asset || p.isBundle ? undefined : t('catalog.no3dCannotPlace')}
                onClick={() => navigate('/rooms', { state: { placeProductId: p.id } })}
              >
                {t('catalog.placeInRoom')}
              </Button>
            )}
            {canInquire && (
              <Button
                block
                variant="secondary"
                disabled={switching}
                data-testid="ask-vendor-bar"
                onClick={() => navigate(`/messages/new?product=${p.slug}`)}
              >
                {t('catalog.askVendor')}
              </Button>
            )}
          </div>
        </div>
      )}

      <ProductMiniHeader
        watch={titleBlock}
        image={p.images[0]?.url}
        name={p.name}
        price={
          <>
            {offerPriceFormat(p)(price)}
            {p.kind === 'SURFACE' && priceUnitSuffix(p.surface?.priceUnit)}
          </>
        }
        action={
          (placeable || canInquire) && (
            <Button
              size="sm"
              className="h-9 rounded-lg"
              disabled={switching}
              data-testid="product-mini-action"
              onClick={() =>
                placeable
                  ? navigate('/rooms', { state: { placeProductId: p.id } })
                  : navigate(`/messages/new?product=${p.slug}`)
              }
            >
              {t(placeable ? 'catalog.placeInRoom' : 'catalog.askVendor')}
            </Button>
          )
        }
      />

      {viewerOpen && (
        <MediaViewer
          images={p.images}
          index={imageIndex}
          alt={p.name}
          onIndex={setImageIndex}
          onClose={() => setViewerOpen(false)}
        />
      )}
      {modelOpen && p.asset?.glbUrl && (
        <ModelViewer
          product={p}
          urls={viewerTierUrls(p.asset, { embedded: false })}
          alt={p.name}
          onClose={() => setModelOpen(false)}
        />
      )}
    </article>
  );
}
