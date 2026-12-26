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

/** A click this soon after the hover opened the menu was aimed at opening it, so it does not close it. */
const HOVER_CLICK_MS = 300;

/** The pointer behind a click (Chrome/Safari fire clicks as PointerEvents); undefined for keyboard clicks. */
const pointerTypeOf = (event: React.MouseEvent) =>
  event.detail > 0 ? (event.nativeEvent as Partial<PointerEvent>).pointerType : undefined;
const isTouch = (event: React.MouseEvent) => {
  const type = pointerTypeOf(event);
  return type === 'touch' || type === 'pen';
};

/**
 * "Kategoriler" dropdown on the Discover category bar, anchored under its button: top-level categories on the left, the
 * hovered one's subcategories on the right. A mouse opens it by hovering the trigger and it closes shortly after the
 * pointer leaves; touch and keyboard open it with a click. A click on the trigger toggles it (except right after the
 * hover opened it); after a click closes it, it stays closed until the pointer leaves and enters again. Escape, a click
 * outside or picking a category closes it.
 */
export function CategoryMenu({ categories, selected, onSelect, onOpenChange }: CategoryMenuProps) {
  const { t } = useTranslation();
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const hoverOpenedAt = useRef(0);
  const [open, setOpenState] = useState(false);
  const selectedTop = categories.find(
    (c) => c.slug === selected || c.children.some((child) => child.slug === selected),
  );
  const [activeId, setActiveId] = useState<string | undefined>();
  const active =
    categories.find((c) => c.id === activeId) ?? selectedTop ?? categories[0] ?? undefined;

  const setOpen = (next: boolean) => {
    window.clearTimeout(closeTimer.current);
    if (!next) hoverOpenedAt.current = 0;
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
      className="relative shrink-0"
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
          // Touch fires pointerenter before click, so only a mouse opens on enter.
          if (event.pointerType !== 'mouse' || open) return;
          setOpen(true);
          hoverOpenedAt.current = Date.now();
        }}
        onClick={() => {
          if (open && Date.now() - hoverOpenedAt.current < HOVER_CLICK_MS) return;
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
        // The top padding (not a margin) keeps the pointer inside the menu on its way from the button to the panel.
        // The widths leave the page gutters (px-4, md:px-16) free on both sides.
        <div className="absolute left-0 top-full z-10 w-[min(44rem,calc(100vw-2rem))] pt-2 md:w-[min(44rem,calc(100vw-8rem))]">
          <div
            id={panelId}
            role="region"
            aria-label={t('catalog.categoryMenu.open')}
            className="grid grid-cols-[9.5rem_minmax(0,1fr)] overflow-hidden rounded-2xl border border-ink-200 bg-ink-50 shadow-lg md:grid-cols-[13rem_minmax(0,1fr)]"
          >
            <ul className="max-h-[min(60vh,480px)] overflow-y-auto border-r border-ink-200 py-2">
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
              <div className="max-h-[min(60vh,480px)] overflow-y-auto px-4 py-4 md:px-6">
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
                  <ul className="grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2">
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
