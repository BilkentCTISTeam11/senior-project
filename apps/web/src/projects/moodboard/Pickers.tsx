import { ImageOff } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { formatPrice, priceUnitSuffix, type ProductQuery, useInfiniteProducts } from '../../catalog/catalog.api';
import { DisplayOnlyBadge } from '../../components/catalog/DisplayOnlyBadge';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field, Select } from '../../components/ui/Field';
import { type EditorProduct, fetchProductsBatch } from '../../editor/editor.api';
import { cn } from '../../lib/cn';
import { toErrorText } from '../../lib/errorText';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { useExternalProducts } from '../externalProducts.api';
import { answerLost, brokenOff, type NewTile, type Tile, useAddTile } from './moodboard.api';
import { confirmOnce } from './notices';
import { AfterPicture } from './AfterPicture';

const SCOPE = 'projects.moodboard';
const SURFACES = ['FLOOR', 'WALL', 'CEILING'] as const;
const STANDARD = '';

export interface PickerProps {
  projectId: string;
  tiles: readonly Tile[];
  /** No more tiles can be added. */
  full: boolean;
  /** Sends an order that still waits. */
  beforeWrite: () => void;
  /** An add that failed after its row had gone; `reason` for one that was never sent. */
  onFailed: (error: unknown, name: string, reason?: string) => void;
}

/** The list scrolls in its own box, so the board stays in reach. */
const box = 'max-h-[min(28rem,60dvh)] divide-y divide-ink-200 overflow-y-auto rounded-xl border border-ink-200';

/** Furniture or materials of the catalogue. It stays open for several picks. */
export function CataloguePicker({ kind, ...rest }: PickerProps & { kind: 'PRODUCT' | 'MATERIAL' }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [surface, setSurface] = useState<ProductQuery['surfaceTarget']>();
  const q = useDebouncedValue(search.trim(), 300) || undefined;
  const listing = useInfiniteProducts({ kind: kind === 'MATERIAL' ? 'SURFACE' : 'OBJECT', surfaceTarget: surface, q, pageSize: 24 });
  // A product that moved between two pages meanwhile comes twice.
  const cards = [...new Map(listing.data?.pages.flatMap((page) => page.items).map((c) => [c.id, c])).values()];
  /** The results are those of the last search or surface. */
  const old = search.trim() !== (q ?? '') || listing.isPlaceholderData;
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const list = useRef<HTMLUListElement>(null);
  /** After "Daha fazla göster", which may go with the last page, the focus goes on to the first new row. */
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    if (firstNew.current === null || cards.length <= firstNew.current) return;
    list.current?.querySelectorAll<HTMLElement>('[data-pick]')[firstNew.current]?.querySelector('button')?.focus();
    firstNew.current = null;
  }, [cards.length]);
  const more = () => {
    firstNew.current = cards.length;
    void listing.fetchNextPage().then(({ isError }) => {
      if (isError) firstNew.current = null;
    });
  };
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          ref={field}
          type="search"
          label={t(`${SCOPE}.picker.search.${kind}`)}
          value={search}
          onChange={(e) => {
            firstNew.current = null;
            setSearch(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !search) return;
            e.stopPropagation(); // the picker stays
            setSearch(''); // not every browser does it
          }}
        />
        {kind === 'MATERIAL' && (
          <Select label={t(`${SCOPE}.picker.surface`)} value={surface ?? ''} onChange={(e) => setSurface((e.target.value || undefined) as typeof surface)}>
            <option value="">{t(`${SCOPE}.picker.surfaces.ALL`)}</option>
            {SURFACES.map((s) => <option key={s} value={s}>{t(`${SCOPE}.picker.surfaces.${s}`)}</option>)}
          </Select>
        )}
      </div>
      {listing.isPending && <p role="status" className="text-sm text-ink-500">{t('common.loading')}</p>}
      {listing.isError && !listing.data && <Failed text={t(`${SCOPE}.picker.failed`)} onRetry={() => void listing.refetch()} />}
      {listing.data && cards.length === 0 && <p role="status" className="text-sm text-ink-500">{t(`${SCOPE}.picker.none`)}</p>}
      {cards.length > 0 && (
        <ul ref={list} aria-label={t(`${SCOPE}.picker.list`)} aria-busy={old} className={cn(box, old && 'opacity-50')}>
          {cards.map((c) => (
            <PickRow
              key={c.id}
              {...rest}
              old={old}
              id={c.id}
              name={c.name}
              image={c.thumbnailUrl}
              onBoard={rest.tiles.some((i) => i.productId === c.id)}
              read={async () => (await fetchProductsBatch([c.id]))[0]}
              tileOf={(variantId) => ({ kind: 'PRODUCT', productId: c.id, variantId })}
            >
              <span className="block break-words text-ink-500">{c.vendor.companyName}</span>
              <span className="block">
                {formatPrice(c.price, c.currency)}{priceUnitSuffix(c.priceUnit)}
                {c.displayOnly ? <DisplayOnlyBadge /> : c.priceIndicative && <IndicativeBadge />}
              </span>
            </PickRow>
          ))}
          {listing.hasNextPage && (
            <li className="p-3">
              {listing.isFetchNextPageError && <p role="alert" className="mb-2 text-sm text-danger-600">{t(`${SCOPE}.picker.moreFailed`)}</p>}
              <Button type="button" variant="secondary" block loading={listing.isFetchingNextPage} disabled={old} onClick={more}>{t('catalog.showMore')}</Button>
            </li>
          )}
        </ul>
      )}
    </>
  );
}

/** The off-platform products of this project. */
export function ExternalPicker(props: PickerProps) {
  const { t } = useTranslation();
  const list = useExternalProducts(props.projectId, true, { refetchOnWindowFocus: 'always' });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => root.current?.focus(), []);
  return (
    <div ref={root} tabIndex={-1} className="outline-none">
      {list.isPending && <p role="status" className="text-sm text-ink-500">{t('common.loading')}</p>}
      {list.isError && <Failed text={t(`${SCOPE}.picker.externalFailed`)} onRetry={() => void list.refetch()} />}
      {list.data?.length === 0 && (
        <p className="text-sm text-ink-500">
          {t(`${SCOPE}.picker.noExternal`)} <Link to={`/projects/${props.projectId}#platform-disi`} className="underline">{t(`${SCOPE}.picker.addExternal`)}</Link>
        </p>
      )}
      {Boolean(list.data?.length) && (
        <ul aria-label={t(`${SCOPE}.picker.list`)} className={box}>
          {list.data!.map((p) => (
            <PickRow
              key={p.id}
              {...props}
              id={p.id}
              name={p.name}
              image={p.photoUrl}
              onBoard={props.tiles.some((i) => i.externalProduct?.id === p.id)}
              tileOf={() => ({ kind: 'EXTERNAL', externalProductId: p.id })}
            >
              <span className="block text-ink-500">{p.price === null ? t('projects.external.noPrice') : formatPrice(p.price)}</span>
            </PickRow>
          ))}
        </ul>
      )}
    </div>
  );
}

function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <Alert tone="danger">
      {text}
      <Button type="button" size="sm" variant="secondary" className="ml-2 h-11" onClick={onRetry}>{t('projects.retry')}</Button>
    </Alert>
  );
}

/** One product with "Ekle". `read` gives the product as it is now, because the list may be old and does not know the variants. */
function PickRow({ projectId, id, name, image, onBoard, full, old = false, read, tileOf, beforeWrite, onFailed, children }: Omit<PickerProps, 'tiles'> & {
  id: string;
  name: string;
  image: string | null;
  onBoard: boolean;
  /** From the last search: it cannot be added while the new one runs. */
  old?: boolean;
  read?: () => Promise<EditorProduct | undefined>;
  tileOf: (variantId: string | null) => NewTile;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const add = useAddTile(projectId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The variants to choose from; null while nothing is asked. */
  const [variants, setVariants] = useState<EditorProduct['variants'] | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const button = useRef<HTMLButtonElement>(null);
  // A disabled button loses the focus: it comes back when the work or the question is over, unless the person went on.
  const back = useRef(false);
  useEffect(() => {
    if (busy || variants || !back.current) return;
    back.current = false;
    const own = button.current;
    if (document.activeElement !== document.body && document.activeElement !== own) return;
    (own?.disabled ? own.closest('section') : own)?.focus();
  }, [busy, variants]);
  // The board may be full now, which can be known a moment later: then the button stays off, and the panel gets the focus.
  useLayoutEffect(() => {
    if (full && button.current && document.activeElement === button.current) button.current.closest('section')?.focus();
  }, [full]);

  /** Reads the product and asks for its variant; adds it at once when it has none and `ask` is not set. */
  const look = async (ask: boolean): Promise<void> => {
    let product: EditorProduct | undefined;
    try {
      product = await read!();
    } catch {
      return here.current ? setError(t(`${SCOPE}.picker.readFailed`)) : onFailed(null, name, t(`${SCOPE}.picker.readFailed`));
    }
    const offered = product?.available ? product.variants.filter((v) => v.available) : [];
    if (!product?.available || (offered.length > 0 && !here.current)) {
      const reason = t(product?.available ? `${SCOPE}.picker.needsOption` : `${SCOPE}.picker.gone`);
      if (!here.current) return onFailed(null, name, reason);
      setVariants(null);
      return setError(reason);
    }
    if (offered.length > 0) return setVariants(offered);
    setVariants(null);
    if (!ask) await send(null);
  };
  const send = async (variantId: string | null): Promise<void> => {
    beforeWrite();
    try {
      await add.mutateAsync(tileOf(variantId));
      setVariants(null);
      confirmOnce(t(`${SCOPE}.added`));
    } catch (e) {
      if (brokenOff(e)) return; // the person who added it is gone
      const withdrawn = isApiError(e) && e.code === 'MOODBOARD_PRODUCT_INVALID';
      const reason = withdrawn && variantId === null ? t(`${SCOPE}.picker.gone`) : answerLost(e) ? t(`${SCOPE}.addLost`) : toErrorText(t, e, SCOPE);
      if (!here.current) return onFailed(e, name, withdrawn ? reason : undefined);
      setError(reason);
      if (withdrawn && read) await look(true);
    }
  };
  const run = async (work: () => Promise<void>) => {
    back.current = true;
    setError(null);
    setBusy(true);
    await work();
    setBusy(false);
  };

  return (
    <li data-pick={id} className="p-3 text-sm">
      <div className="flex items-center gap-3">
        {image ? (
          <img src={image} alt="" loading="lazy" className="size-14 shrink-0 rounded-lg border border-ink-200 object-cover" />
        ) : (
          <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-300"><ImageOff className="size-5" aria-hidden /></span>
        )}
        <div className="min-w-0 flex-1">
          <span className="line-clamp-2 break-words font-semibold">{name}</span>
          {children}
          {onBoard && <span className="block text-xs font-medium text-emerald-600">{t(`${SCOPE}.picker.onBoard`)}</span>}
        </div>
        {!variants && (
          <Button ref={button} type="button" size="sm" variant="secondary" className="h-11 shrink-0" loading={busy} disabled={full || old} aria-label={t(`${SCOPE}.picker.addNamed`, { name })} onClick={() => void run(() => (read ? look(false) : send(null)))}>
            {t(`${SCOPE}.addYes`)}
          </Button>
        )}
      </div>
      <AfterPicture projectId={projectId} write={add} />
      {error && <p role="alert" className="mt-2 text-danger-600">{error}</p>}
      {variants && (
        <VariantQuestion
          // New variants after a refusal are a new question.
          key={variants.map((v) => v.id).join()}
          name={name}
          variants={variants}
          busy={busy}
          full={full || old}
          onYes={(variantId) => void run(() => send(variantId))}
          onNo={() => {
            back.current = true;
            setError(null);
            setVariants(null);
          }}
        />
      )}
    </li>
  );
}

function VariantQuestion({ name, variants, busy, full, onYes, onNo }: {
  name: string;
  variants: EditorProduct['variants'];
  busy: boolean;
  full: boolean;
  onYes: (variantId: string | null) => void;
  onNo: () => void;
}) {
  const { t } = useTranslation();
  const [variant, setVariant] = useState(STANDARD);
  const select = useRef<HTMLSelectElement>(null);
  const asked = useRef(false);
  // At first, and again after a refusal: a disabled button loses the focus.
  useEffect(() => {
    if (busy || (asked.current && document.activeElement !== document.body)) return;
    asked.current = true;
    select.current?.focus();
  }, [busy]);
  return (
    <div
      className="mt-2 space-y-2"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // the picker stays
        if (!busy) onNo();
      }}
    >
      <Select ref={select} label={t(`${SCOPE}.picker.option`, { name })} value={variant} onChange={(e) => setVariant(e.target.value)}>
        <option value={STANDARD}>{t(`${SCOPE}.standard`)}</option>
        {variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
      </Select>
      <div className="flex gap-2">
        <Button type="button" size="sm" className="h-11" loading={busy} disabled={full} onClick={() => onYes(variant || null)}>{t(`${SCOPE}.addYes`)}</Button>
        <Button type="button" size="sm" variant="secondary" className="h-11" disabled={busy} onClick={onNo}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}
