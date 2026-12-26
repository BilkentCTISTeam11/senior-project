import { ensureCounterClockwise, formatLength, headingTo, type LengthUnit } from '@keyif/scene-engine';
import { type Vec2 } from '@keyif/scene-schema';
import { useReducer, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { closeOutline, crossingWalls, FIRST_INPUT, input, isTyping, typedOf, type DrawAction, type DrawRefusal, type Placed } from './drawState';
import { MAX_WALL_M, MIN_WALL_M } from './limits';

interface WallDrawingOptions {
  outline: readonly Vec2[];
  unit: LengthUnit;
  onOutline: (outline: Vec2[]) => void;
  /** Counter-clockwise, as every closed outline of the page. `byPointer`: a finger or the mouse closed it, so the page must not jump to a field. */
  onClosed: (outline: Vec2[], byPointer: boolean) => void;
  say: (sentence: string) => void;
}

const DIRECTIONS: Record<number, 'right' | 'up' | 'left' | 'down'> = { 0: 'right', 90: 'up', 180: 'left', 270: 'down' };

/** PRO-V2-14: what the sheet, the bar and the page share while an outline is open: the fields and switches, and what each step does and says. */
export function useWallDrawing({ outline, unit, onOutline, onClosed, say }: WallDrawingOptions) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? 'tr';
  const [state, act] = useReducer(input, FIRST_INPUT);
  const [pointing, setPointing] = useState(false);
  /** What closing made of the last wall, in metres, for as long as the walls stay as they were closed. */
  const [last, setLast] = useState<{ of: readonly Vec2[]; length: number } | null>(null);
  const length = (metres: number, of: LengthUnit) => formatLength(metres, of, language);
  const lastWall = (metres: number) => t('rooms.draw.lastWall', { length: length(metres, unit), unit });

  const sentence = (refusal: DrawRefusal): string => {
    const of = state.unit ?? unit;
    const elsewhere = (why: string) => `${why} ${t('stands' in refusal ? 'rooms.draw.wayBack' : 'rooms.draw.wayOut')}`;
    switch (refusal.kind) {
      case 'RANGE':
        return t('lengthField.OUT_OF_RANGE', { min: length(MIN_WALL_M, of), max: length(MAX_WALL_M, of), unit: of });
      case 'LENGTH':
        return t(`lengthField.${refusal.reason}`, { example: length(of === 'mm' ? 3.85 : 3.855, of), unit: of });
      case 'EMPTY':
        return t('lengthField.EMPTY');
      case 'ANGLE':
        return t('rooms.draw.angleWrong');
      case 'SPIKE':
        return elsewhere(t('rooms.wallTools.SPIKE', { wall: refusal.walls[0] + 1, other: refusal.walls[1] + 1 }));
      case 'DOUBLED':
        return elsewhere(t('rooms.draw.DOUBLED'));
      case 'SHORT':
        return elsewhere(t('rooms.draw.SHORT', { min: length(MIN_WALL_M, unit), unit }));
      case 'LONG':
        return elsewhere(t('rooms.draw.LONG', { max: length(MAX_WALL_M, unit), unit }));
      case 'LONG_CLOSE':
        return t('rooms.draw.LONG_CLOSE', { max: length(MAX_WALL_M, unit), unit });
      case 'NEAR':
        return refusal.close ? `${t('rooms.draw.NEAR')} ${t('rooms.draw.pressClose')}` : elsewhere(t('rooms.draw.NEAR'));
      default:
        return t(`rooms.draw.${refusal.kind}`);
    }
  };
  const refuse = (refusal: DrawRefusal) => {
    act({ type: 'refused', refusal });
    say(sentence(refusal));
  };

  const placed = (result: Placed, byPointer = false) => {
    if (result.refusal) return refuse(result.refusal);
    const next = result.closed ?? result.outline;
    if (!next) return;
    if (result.closed) {
      act({ type: 'placed' });
      const outline = ensureCounterClockwise(next);
      const changed = result.lastWall;
      setLast(changed === undefined ? null : { of: outline, length: changed });
      say([t('rooms.draw.saidClosed', { walls: next.length }), changed !== undefined && lastWall(changed), crossingWalls(outline, true).length > 0 && t('rooms.validation.crossing')].filter(Boolean).join(' '));
      return onClosed(outline, byPointer);
    }
    // The first corner alone takes nothing of what was typed for its wall.
    act({ type: next.length === 1 ? 'calm' : 'placed' });
    onOutline(next);
    const [from, to] = next.slice(-2);
    if (!from || !to) return say(t('rooms.draw.saidCorner'));
    const angle = headingTo(from, to) ?? 0;
    const wall = t('rooms.draw.saidWall', { wall: next.length - 1, length: length(Math.hypot(to[0] - from[0], to[1] - from[1]), unit), unit, angle: (Math.round(angle * 10) / 10).toLocaleString(language) });
    // Said with the wall that crosses, not with every one after it.
    say(crossingWalls(next).length > crossingWalls(outline).length ? `${wall} ${t('rooms.validation.crossing')}` : wall);
  };
  const typed = typedOf(state);

  return {
    state,
    act: (action: DrawAction) => act(action),
    setPointing,
    placed,
    /** Something says where the next wall goes to; the first corner needs nothing. */
    canAdd: outline.length === 0 || pointing || state.arrow !== null || state.angle !== '',
    refusal: state.refusal && sentence(state.refusal),
    refuse,
    /** Of a closed outline: the length its last wall has got, when it is not the one that was typed or drawn. */
    lastWall: (closed: readonly Vec2[]) => (last?.of === closed ? lastWall(last.length) : null),
    close: () => placed(closeOutline(outline, 'typed' in typed ? typed.typed.length : undefined)),
    undo: () => {
      if (outline.length === 0) return;
      act({ type: 'calm' });
      onOutline(outline.slice(0, -1));
      say(t('rooms.draw.saidUndo'));
    },
    clear: () => {
      if (outline.length === 0) return;
      act({ type: 'placed' });
      onOutline([]);
      say(t('rooms.draw.saidClear'));
    },
    /** What the keys do on the sheet and in the fields. A button says its own state, a key does not, so it is said here. */
    byKey: {
      arrow: (angle: number) => {
        act({ type: 'arrow', angle });
        say(t('rooms.draw.saidDirection', { direction: t(`rooms.draw.${DIRECTIONS[angle]!}`) }));
      },
      ortho: () => {
        act({ type: 'ortho' });
        say(t(state.ortho ? 'rooms.draw.saidOrthoOff' : 'rooms.draw.saidOrthoOn'));
      },
      /** Escape takes back what was typed. False when there is nothing: then it leaves the sheet. */
      takeBack: () => {
        if (!isTyping(state)) return false;
        act({ type: 'placed' });
        say(t('rooms.draw.saidEscape'));
        return true;
      },
    },
    /** The pointer is on a good place: the sentence about the last refusal has done its work. */
    calm: () => act({ type: 'calm' }),
  };
}
export type WallDrawingControls = ReturnType<typeof useWallDrawing>;
