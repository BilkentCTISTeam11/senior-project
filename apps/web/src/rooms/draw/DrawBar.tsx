import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Maximize, Minus, Plus, RotateCcw, SquareDashedMousePointer, Undo2, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { type LengthUnit } from '@keyif/scene-engine';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { Field } from '../../components/ui/Field';
import { cn } from '../../lib/cn';
import { ZOOM_STEP } from './drawView';
import { type WallDrawingControls } from './useWallDrawing';

interface DrawBarProps {
  controls: WallDrawingControls;
  unit: LengthUnit;
  corners: number;
  /** From 768 px on everything stands in one bar. Below, two rows and a second level behind "Araçlar". */
  wide: boolean;
  /** Some pointer cannot hover, so a typed length needs the arrows: on a tablet they stand in a row of their own. */
  arrows: boolean;
  lengthField: RefObject<HTMLInputElement | null>;
  /** The field that has the focus. It outlives the bar, which is drawn anew in another place when a phone is turned. */
  focusedRef: RefObject<'length' | 'angle' | null>;
  onAdd: () => void;
  onZoom: (factor: number) => void;
  onFit: () => void;
}

const ARROWS: [number, 'left' | 'up' | 'down' | 'right', LucideIcon][] = [[180, 'left', ArrowLeft], [90, 'up', ArrowUp], [270, 'down', ArrowDown], [0, 'right', ArrowRight]];

interface BarButtonProps {
  name: string;
  onClick: () => void;
  icon?: LucideIcon;
  /** Only the icon is seen. */
  bare?: boolean;
  /** Greyed, but still in the order of Tab, and a press says what is missing. */
  off?: boolean;
  why?: string;
  pressed?: boolean;
  primary?: boolean;
  grow?: boolean;
  /** Four of them share a row of 334 px. */
  tight?: boolean;
}
function BarButton({ name, onClick, icon: Icon, bare, off, why, pressed, primary, grow, tight }: BarButtonProps) {
  const hint = useId();
  return (
    <Button
      type="button"
      size="sm"
      variant={primary ? 'primary' : 'secondary'}
      aria-label={bare ? name : undefined}
      title={bare ? name : undefined}
      aria-pressed={pressed}
      aria-disabled={off || undefined}
      aria-describedby={off && why ? hint : undefined}
      className={cn(
        'h-11 min-w-11 whitespace-nowrap',
        bare && 'px-0',
        tight && 'px-2',
        grow && 'flex-auto',
        off && (primary ? 'bg-ink-300 hover:bg-ink-300' : 'text-ink-300 hover:bg-white'),
        pressed && 'border-emerald-500 bg-emerald-500 text-white hover:bg-emerald-500',
      )}
      onClick={onClick}
    >
      {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
      {!bare && name}
      {off && why && <span id={hint} className="sr-only">{why}</span>}
    </Button>
  );
}

/** PRO-V2-14 section 6: length, angle and the switches of the wall drawing. */
export function DrawBar({ controls, unit, corners, wide, arrows, lengthField, focusedRef, onAdd, onZoom, onFit }: DrawBarProps) {
  const { t } = useTranslation();
  const { state, act, refusal } = controls;
  const [focused, setFocused] = useState(false);
  const angleField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field = focusedRef.current === 'length' ? lengthField : angleField;
    if (focusedRef.current) field.current?.focus({ preventScroll: true });
  }, [focusedRef, lengthField]);
  const [tools, setTools] = useState(false);
  const typing = focused || state.length !== '';
  const kind = state.refusal?.kind;
  const lengthWrong = kind === 'LENGTH' || kind === 'RANGE' || kind === 'EMPTY';

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') onAdd();
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') controls.byKey.arrow(event.key === 'ArrowUp' ? 90 : 270);
    else if (event.key === 'F8') controls.byKey.ortho();
    else if (event.key === 'Escape') controls.byKey.takeBack();
    else return;
    event.preventDefault();
  };
  const undo = (bare?: boolean) => <BarButton name={t('rooms.draw.undo')} onClick={controls.undo} icon={wide || bare ? Undo2 : undefined} off={corners === 0} bare={bare} grow={!wide && !bare} tight={!wide && !bare} />;
  const close = (bare?: boolean) => <BarButton name={t('rooms.draw.close')} onClick={controls.close} icon={bare ? Check : undefined} off={corners < 3} why={t('rooms.draw.FEW')} bare={bare} grow={!wide && !bare} tight={!wide && !bare} />;
  const clear = <BarButton name={t('rooms.draw.clear')} onClick={controls.clear} icon={RotateCcw} off={corners === 0} />;
  const snap = <Chip className="min-h-11 px-3" active={state.snap} onClick={() => act({ type: 'snap' })}>{t('rooms.draw.snap')}</Chip>;
  const ortho = <Chip className={cn('min-h-11', wide ? 'px-3' : 'px-2.5')} active={state.ortho} onClick={() => act({ type: 'ortho' })}>{t('rooms.draw.ortho')}</Chip>;
  const view = (
    <>
      <BarButton name={t('homes.plan.zoomOut')} onClick={() => onZoom(1 / ZOOM_STEP)} icon={Minus} bare />
      <BarButton name={t('homes.plan.zoomIn')} onClick={() => onZoom(ZOOM_STEP)} icon={Plus} bare />
      <BarButton name={t('rooms.draw.fit')} onClick={onFit} icon={Maximize} bare />
    </>
  );
  const level = (
    <BarButton
      name={t('rooms.draw.tools')}
      icon={typing ? Wrench : undefined}
      bare={typing}
      grow={!typing}
      tight={!typing}
      pressed={tools}
      onClick={() => {
        // The level needs the room of the on-screen keyboard.
        if (!tools) (document.activeElement as HTMLElement | null)?.blur();
        setTools(!tools);
      }}
    />
  );
  const directions = (grow: boolean) => ARROWS.map(([angle, name, icon]) => (
    <BarButton key={name} name={t(`rooms.draw.${name}`)} icon={icon} bare grow={grow} pressed={state.arrow === angle} onClick={() => act({ type: 'arrow', angle: state.arrow === angle ? null : angle })} />
  ));
  const row = (children: ReactNode, more?: string) => <div className={cn('flex items-center gap-2', more)}>{children}</div>;

  return (
    <div
      role="group"
      aria-label={t('rooms.draw.bar')}
      data-testid="draw-bar"
      className="space-y-2"
      // A press on a button leaves the focus in the field: the on-screen keyboard stays, and the buttons do not change places under the finger.
      // A key that is held down counts once, also on a button. Those that belong to the text of a field go on as usual.
      onKeyDownCapture={(event) => {
        if (!event.repeat || !['Enter', 'F8', 'Escape', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onMouseDown={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}
    >
      {!wide && refusal && (
        <div className="flex items-center gap-2 [&>button]:flex-none">
          <p className="min-w-0 flex-1 text-sm text-danger-600" data-testid="draw-refusal">{refusal}</p>
          {/* It asks for "Kapat", which stands in the second level while a length is typed. */}
          {kind === 'NEAR' && typing && !tools && close()}
        </div>
      )}
      {!wide && tools && row(<>{snap}{view}{typing && undo(true)}{typing && close(true)}</>)}
      {!wide && tools && row(clear)}
      {row(
        <>
          <Field
            ref={lengthField}
            className={cn('min-w-0 flex-1 [&_input]:scroll-mb-44', lengthWrong && '[&_input]:border-danger-600')}
            label={t('rooms.lengths.wall', { unit: state.unit ?? unit })}
            type="text"
            inputMode={(state.unit ?? unit) === 'mm' ? 'numeric' : 'decimal'}
            autoComplete="off"
            enterKeyHint="enter"
            aria-invalid={lengthWrong || undefined}
            value={state.length}
            onFocus={() => { focusedRef.current = 'length'; setFocused(true); setTools(false); }}
            onBlur={() => { focusedRef.current = null; setFocused(false); }}
            onChange={(event) => act({ type: 'length', text: event.target.value, unit })}
            onKeyDown={onKeyDown}
          />
          <Field
            ref={angleField}
            className={cn('w-24', kind === 'ANGLE' && '[&_input]:border-danger-600')}
            label={t('rooms.draw.angle')}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="enter"
            aria-invalid={kind === 'ANGLE' || undefined}
            value={state.angle}
            onFocus={() => { focusedRef.current = 'angle'; setTools(false); }}
            onBlur={() => { focusedRef.current = null; }}
            onChange={(event) => act({ type: 'angle', text: event.target.value })}
            onKeyDown={onKeyDown}
          />
          <BarButton name={t('rooms.draw.add')} onClick={onAdd} primary off={!controls.canAdd} why={t('rooms.draw.DIRECTION')} />
          {wide && close()}
        </>,
        'items-end [&>button]:h-12',
      )}
      {wide && arrows && row(directions(false))}
      {wide && row(<>{ortho}{snap}{view}{undo()}{clear}</>, 'flex-wrap gap-1.5')}
      {!wide && !typing && row(<>{undo()}{ortho}{close()}{level}</>)}
      {!wide && typing && row(
        <>
          {directions(true)}
          <BarButton name={t('rooms.draw.ortho')} icon={SquareDashedMousePointer} bare pressed={state.ortho} onClick={() => act({ type: 'ortho' })} />
          {level}
        </>,
      )}
    </div>
  );
}
