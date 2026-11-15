import { useId } from 'react';
import { useBadgeSide } from '../FloatingSelectionToolbar';

/** Selection toolbar button: 32 px with a mouse, 44 px (WCAG 2.5.5) on touch-first or narrow screens, or when `large`. */
export function ToolbarButton({
  ref,
  label,
  onClick,
  children,
  danger,
  pressed,
  large,
  unavailable,
  cornerOnPhone,
  testId,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
  pressed?: boolean;
  large?: boolean;
  /** Why the action cannot run now: the button stays (focusable, aria-disabled) and explains itself on press. */
  unavailable?: string;
  /**
   * Owner (test 58.2): below md the button floats as a round badge just above the toolbar's right end instead of taking
   * a slot in the row (the phone row is full; a slot would wrap it onto a second line). 36 px visible, 44 px hit area,
   * clear of the row's own buttons.
   */
  cornerOnPhone?: boolean;
  testId?: string;
}) {
  const reasonId = useId();
  const side = useBadgeSide();
  const size = cornerOnPhone
    ? `md:size-8 md:pointer-coarse:size-11 max-md:absolute ${side === 'above' ? 'max-md:-top-12' : 'max-md:top-[calc(100%+0.75rem)]'} max-md:right-1 max-md:size-9 max-md:rounded-full max-md:border max-md:border-ink-200 max-md:bg-white max-md:shadow-md max-md:after:absolute max-md:after:-inset-1 max-md:after:content-[""]`
    : large
      ? 'size-11'
      : 'size-8 max-md:size-11 pointer-coarse:size-11';
  return (
    <button
      ref={ref}
      data-testid={testId}
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={unavailable ? true : undefined}
      aria-describedby={unavailable ? reasonId : undefined}
      title={unavailable ?? label}
      onClick={onClick}
      className={
        (danger
          ? `flex ${size} items-center justify-center rounded-md text-danger-600 hover:bg-danger-50`
          : `flex ${size} items-center justify-center rounded-md text-ink-700 hover:bg-ink-100`) +
        // A pressed toggle reads as pressed, not only to assistive technology.
        (pressed ? ' bg-ink-200 ring-1 ring-inset ring-ink-400' : '') +
        (unavailable ? ' opacity-50' : '')
      }
    >
      {children}
      {unavailable && (
        <span id={reasonId} className="sr-only">
          {unavailable}
        </span>
      )}
    </button>
  );
}
