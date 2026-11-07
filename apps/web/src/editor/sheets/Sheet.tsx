import { X } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { FLOAT_SHADOW } from '../chrome/Fab';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Optional strip rendered under the title (e.g. the room panel's tabs). */
  tabs?: ReactNode;
  /**
   * CV3-05a §6.1 (M9): `false` keeps the 3D view usable: no backdrop, the wrapper lets pointers through and only the
   * panel takes them; on phones the panel is at most 45 % of the height. The panel also locks page zoom gestures, text
   * selection and the iOS callout (CV2-13 A2/A3), so a drag on it never zooms or selects.
   */
  modal?: boolean;
  /** Extra test id on the panel. */
  testId?: string;
  /** CV3-05a §6.1: a modal sheet stacked over the non-modal kitchen sheet (above it; `aria-modal`). */
  stacked?: boolean;
}

/**
 * Editor panel. From md up it floats to the left of the tool rail (Figma "CatalogPanel" /
 * "CostSummaryPanel": 420 px, 20 px radius) and does not block the viewport; on phones it is a
 * bottom sheet over a dimmed viewport (FR-MOB-06).
 */
export function Sheet({ title, onClose, children, tabs, modal = true, testId, stacked = false }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  // Focus moves into the panel when it opens and back to whatever opened it when it closes.
  // Review a11y M5: a stacked sheet says `aria-modal`, so it behaves that way: the panels underneath (the kitchen sheet) are
  // `inert` while it is open (not reachable by Tab, hidden from assistive technology), and Tab / Shift+Tab loop inside it.
  // The 3D view stays usable (a tap on another module retargets the sheet). The panels are released before focus goes back
  // to the opener, which lives in one of them.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const self = dialog.current;
    const others = stacked
      ? [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter((d) => d !== self && !d.contains(self) && !d.hasAttribute('inert'))
      : [];
    self?.focus();
    for (const d of others) d.setAttribute('inert', '');
    return () => {
      for (const d of others) d.removeAttribute('inert');
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
    };
    // Mount only: `stacked` never changes for one sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const trapTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!stacked || event.key !== 'Tab') return;
    const root = dialog.current;
    if (!root) return;
    const focusable = [...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')].filter(
      (el) => !el.hasAttribute('disabled') && el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true',
    );
    if (!focusable.length) return;
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === root)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  return (
    <div
      ref={dialog}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      aria-modal={stacked ? true : modal ? undefined : false}
      onKeyDown={trapTab}
      className={cn(
        'absolute inset-0 flex',
        stacked ? 'z-30' : 'z-20',
        ' items-end outline-none md:inset-auto md:right-[108px] md:top-[104px] md:block md:w-[420px] md:max-w-[calc(100%-140px)]',
        !modal && 'pointer-events-none md:pointer-events-auto',
      )}
    >
      {modal && (
        // The backdrop is a tap target only: the X below is the named way to close (keyboard and screen readers).
        <button type="button" tabIndex={-1} aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-ink-950/30 md:hidden" />
      )}
      <div
        data-testid={testId}
        className={cn(
          'relative flex w-full flex-col rounded-t-[20px] bg-ink-50 shadow-xl md:max-h-[calc(100vh-200px)] md:rounded-[20px]',
          modal ? 'max-h-[78%]' : 'pointer-events-auto max-h-[45%] touch-pan-y select-none',
          FLOAT_SHADOW,
        )}
        style={modal ? undefined : { WebkitTouchCallout: 'none' }}
      >
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-ink-300 md:hidden" aria-hidden />
        <div className="flex items-center gap-2 px-5 pb-2 pt-3 md:pt-5">
          <h2 className="flex-1 text-[17px] font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="-mr-2 flex size-11 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950"
          >
            <X className="size-[18px]" aria-hidden />
          </button>
        </div>
        {tabs && <div className="px-5 pb-3">{tabs}</div>}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1">{children}</div>
      </div>
    </div>
  );
}
