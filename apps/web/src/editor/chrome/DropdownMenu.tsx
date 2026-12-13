import { Check, ChevronDown } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { Fab, type FabSize, FLOAT_SHADOW } from './Fab';

const ITEM_SELECTOR = '[role^="menuitem"]:not([disabled])';

interface DropdownMenuProps {
  /** Accessible name of both the trigger and the menu. */
  label: string;
  icon: ReactNode;
  tone?: 'light' | 'dark';
  size?: FabSize;
  /** Positions the trigger's wrapper (`relative` is always applied). */
  className?: string;
  /** Positions the panel relative to the trigger, e.g. `right-0 top-full mt-2`. */
  panelClassName?: string;
  /** Id of an element describing the trigger (e.g. a state its icon shows). */
  describedBy?: string;
  /** Menu content; call `close()` after an action so the menu does not stay over the viewport. */
  children: (close: () => void) => ReactNode;
  /** Called when the menu opens (60-A: the phone tool rail lowers an open sheet so the menu is not under it). */
  onOpen?: () => void;
}

/**
 * Floating icon button that opens a small action menu (Figma editor chrome). ARIA menu pattern:
 * with the keyboard the first item takes focus on open, ↑/↓/Home/End move between items, Escape closes and returns
 * focus to the trigger, a click outside closes.
 */
export function DropdownMenu({
  label,
  icon,
  tone = 'light',
  size = 'md',
  className,
  panelClassName,
  describedBy,
  children,
  onOpen,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Keyboard activation (Enter/Space) reports click.detail === 0; only then does the first item take focus.
  const openedByKeyboard = useRef(false);

  // No ref access here: this one is handed to the render prop, which runs during render.
  const closeMenu = useCallback(() => setOpen(false), []);
  const closeAndRefocus = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const items = () =>
      Array.from(panel.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []);
    if (openedByKeyboard.current) items()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Escape and Tab both leave the menu. Tab is not cancelled: focus is already on the trigger, so
      // it continues to whatever follows the trigger instead of walking through the items.
      if (e.key === 'Escape' || e.key === 'Tab') {
        closeAndRefocus();
        return;
      }
      const list = items();
      if (list.length === 0) return;
      const at = list.indexOf(document.activeElement as HTMLElement);
      let next: number | null = null;
      if (e.key === 'ArrowDown') next = (at + 1) % list.length;
      else if (e.key === 'ArrowUp')
        next = at < 0 ? list.length - 1 : (at - 1 + list.length) % list.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = list.length - 1;
      if (next === null) return;
      e.preventDefault();
      list[next]?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, closeAndRefocus]);

  // Choosing an item unmounts the focused element with the panel; a keyboard user gets focus back on
  // the trigger (a panel the item opens then takes it from there). Mouse users are left alone.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (wasOpen.current && openedByKeyboard.current && document.activeElement === document.body) {
      trigger.current?.focus();
    }
    wasOpen.current = false;
  }, [open]);

  return (
    <div className={cn('relative', className)}>
      <Fab
        ref={trigger}
        size={size}
        tone={open ? 'dark' : tone} // a menu that is open reads as pressed, like the view toggles
        label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-describedby={describedBy}
        onClick={(e) => {
          openedByKeyboard.current = e.detail === 0;
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {icon}
      </Fab>
      {open && (
        <>
          <div className="fixed inset-0 z-10" aria-hidden onClick={closeMenu} />
          <div
            ref={panel}
            role="menu"
            aria-label={label}
            className={cn(
              'absolute z-20 w-64 rounded-2xl bg-ink-50 p-2',
              FLOAT_SHADOW,
              panelClassName,
            )}
          >
            {children(closeMenu)}
          </div>
        </>
      )}
    </div>
  );
}

const itemClass =
  'flex h-11 w-full items-center gap-2.5 md:h-10 rounded-lg px-3 text-left text-sm text-ink-950 hover:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent';

interface MenuItemProps {
  onClick: () => void;
  icon?: ReactNode;
  /** Radio semantics (a choice among views); leave undefined for a plain action. */
  checked?: boolean;
  /** Checkbox semantics (an on/off setting); pass the current value. */
  toggled?: boolean;
  /** Marks the item whose panel is currently open. */
  active?: boolean;
  /** Disclosure semantics: the item shows / hides a group right below it (pass the current state). */
  expanded?: boolean;
  /** Id of the group an `expanded` item controls. */
  controls?: string;
  disabled?: boolean;
  /** Id of an element describing the item (e.g. why it is disabled). */
  describedBy?: string;
  children: ReactNode;
}

export function MenuItem({
  onClick,
  icon,
  checked,
  toggled,
  active,
  expanded,
  controls,
  disabled,
  describedBy,
  children,
}: MenuItemProps) {
  const stateful = checked !== undefined || toggled !== undefined;
  const on = toggled ?? checked;
  return (
    <button
      type="button"
      role={
        toggled !== undefined
          ? 'menuitemcheckbox'
          : checked !== undefined
            ? 'menuitemradio'
            : 'menuitem'
      }
      aria-checked={stateful ? on : undefined}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      aria-current={active ? 'true' : undefined}
      aria-describedby={describedBy}
      disabled={disabled}
      tabIndex={-1} // arrow keys move between items; Tab leaves the menu
      onClick={onClick}
      className={cn(itemClass, active && 'bg-ink-100 font-medium')}
    >
      {icon ?? (stateful ? <span className="size-4" aria-hidden /> : null)}
      <span className="flex-1">{children}</span>
      {on && <Check className="size-4 text-emerald-600" aria-hidden />}
      {expanded !== undefined && (
        <ChevronDown
          className={cn('size-4 text-ink-500 transition-transform', expanded && 'rotate-180')}
          aria-hidden
        />
      )}
    </button>
  );
}

export function MenuSeparator() {
  return <div className="my-1.5 border-t border-ink-200" role="separator" />;
}
