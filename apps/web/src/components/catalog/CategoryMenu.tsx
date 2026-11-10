import { ChevronRight, Menu } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CategoryNode } from '../../catalog/categories.api';
import { cn } from '../../lib/cn';

interface CategoryMenuProps {
  /** Top-level categories to list (already filtered to the ones with products). */
  categories: CategoryNode[];
  selected: string | undefined;
  onSelect: (slug: string | undefined) => void;
  onOpenChange?: (open: boolean) => void;
}

/** Delay before a hover-opened menu closes once the pointer leaves it, so crossing a small gap does not close it. */
const CLOSE_DELAY_MS = 150;

/** The pointer behind a click (Chrome/Safari fire clicks as PointerEvents); undefined for keyboard clicks. */
const pointerTypeOf = (event: React.MouseEvent) =>
  event.detail > 0 ? (event.nativeEvent as Partial<PointerEvent>).pointerType : undefined;
const isTouch = (event: React.MouseEvent) => {
  const type = pointerTypeOf(event);
  return type === 'touch' || type === 'pen';
};

/**
 * "Kategoriler" mega menu on the Discover category bar (Trendyol-style): top-level categories on the left, the
 * hovered one's subcategories on the right. A mouse opens it by hovering the trigger; touch and keyboard open it with
 * a click. Escape, a click outside or picking a category closes it.
 */
export function CategoryMenu({ categories, selected, onSelect, onOpenChange }: CategoryMenuProps) {
  const { t } = useTranslation();
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const [open, setOpenState] = useState(false);
  const selectedTop = categories.find(
    (c) => c.slug === selected || c.children.some((child) => child.slug === selected),
  );
  const [activeId, setActiveId] = useState<string | undefined>();
  const active =
    categories.find((c) => c.id === activeId) ?? selectedTop ?? categories[0] ?? undefined;

  const setOpen = (next: boolean) => {
    window.clearTimeout(closeTimer.current);
    setOpenState(next);
    onOpenChange?.(next);
    if (next) setActiveId(selectedTop?.id);
  };
  const scheduleClose = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const onDocumentPointerDown = useEffectEvent((event: PointerEvent) => {
    if (!root.current?.contains(event.target as Node)) setOpen(false);
  });
  const onDocumentKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    setOpen(false);
    trigger.current?.focus();
  });
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => onDocumentPointerDown(event);
    const onKeyDown = (event: KeyboardEvent) => onDocumentKeyDown(event);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const pick = (slug: string | undefined) => {
    onSelect(slug);
    setOpen(false);
  };
  const subcategories = active?.children.filter((c) => c.productCount > 0) ?? [];

  return (
    <div
      ref={root}
      className="shrink-0"
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse' && open) window.clearTimeout(closeTimer.current);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && open) scheduleClose();
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setOpen(true);
        }}
        onClick={(event) => {
          // A mouse already opened it on hover; a click then must not close it under the pointer.
          if (open && pointerTypeOf(event) === 'mouse') return;
          setOpen(!open);
        }}
        className={cn(
          'inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-[13px] font-semibold transition-colors',
          open
            ? 'border-ink-950 bg-ink-950 text-white'
            : 'border-ink-200 bg-ink-50 text-ink-950 hover:bg-ink-100',
        )}
      >
        <Menu className="size-4" aria-hidden />
        {t('catalog.categoryMenu.open')}
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-label={t('catalog.categoryMenu.open')}
          className="absolute inset-x-0 top-full z-10 border-y border-ink-200 bg-ink-50 shadow-lg md:px-16"
        >
          <div className="mx-auto grid max-w-[1920px] grid-cols-[9.5rem_minmax(0,1fr)] md:grid-cols-[15rem_minmax(0,1fr)]">
            <ul className="max-h-[min(70vh,560px)] overflow-y-auto border-r border-ink-200 py-2">
              {categories.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    data-category-top={c.slug}
                    aria-current={c.id === active?.id ? 'true' : undefined}
                    onPointerEnter={(event) => {
                      if (event.pointerType === 'mouse') setActiveId(c.id);
                    }}
                    onFocus={() => setActiveId(c.id)}
                    onClick={(event) => {
                      // Touch: the first tap shows the subcategories, a second tap on the same row picks it.
                      if (isTouch(event) && c.id !== active?.id) {
                        setActiveId(c.id);
                        return;
                      }
                      pick(c.slug);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-sm text-ink-800 transition-colors',
                      c.id === active?.id && 'bg-emerald-50 font-semibold text-emerald-700',
                    )}
                  >
                    <span className="min-w-0 truncate">{c.name}</span>
                    <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            {active && (
              <div className="max-h-[min(70vh,560px)] overflow-y-auto px-4 py-4 md:px-8">
                <button
                  type="button"
                  data-category-all={active.slug}
                  onClick={() => pick(active.slug)}
                  className="mb-3 inline-flex items-center gap-1 text-base font-semibold text-emerald-700 hover:underline"
                >
                  {t('catalog.categoryMenu.seeAll', { name: active.name })}
                  <span className="text-sm font-normal text-ink-500">({active.productCount})</span>
                  <ChevronRight className="size-4" aria-hidden />
                </button>
                {subcategories.length > 0 && (
                  <ul className="grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {subcategories.map((child) => (
                      <li key={child.id}>
                        <button
                          type="button"
                          data-category-sub={child.slug}
                          aria-pressed={child.slug === selected}
                          onClick={() => pick(child.slug)}
                          className={cn(
                            'w-full rounded-md py-1.5 text-left text-sm text-ink-700 transition-colors hover:text-emerald-700',
                            child.slug === selected && 'font-semibold text-emerald-700',
                          )}
                        >
                          {child.name}
                          <span className="ml-1 text-xs text-ink-400">({child.productCount})</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
