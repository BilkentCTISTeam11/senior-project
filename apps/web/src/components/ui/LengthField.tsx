import { formatLength, parseLength, type LengthRefusal, type LengthUnit } from '@keyif/scene-engine';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Field } from './Field';

export interface LengthFieldProps {
  /** Which field this is, for `onRefused`. */
  name: string;
  /** Gets the unit of the text in the field, which is not always `unit`: see below. */
  label: (unit: LengthUnit) => string;
  /** Metres. Null: there is no good value, and `text` is shown with its error until one is typed. */
  value: number | null;
  /** The text without a good value, in centimetres (a kept draft). */
  text?: string;
  unit: LengthUnit;
  /** Metres. */
  min: number;
  max: number;
  /** Once per change, on Enter or when the field is left. A sentence in return refuses the length: it is shown and the text stays. */
  onCommit: (metres: number) => string | undefined;
  /**
   * Every keystroke; null for a text that is no good length. A form may keep it and hand it back as `value`: Escape, and the first text typed again,
   * give the number from before the edit, with its remainder.
   */
  onDraft?: (metres: number | null, reason: LengthRefusal | 'OUT_OF_RANGE' | null) => void;
  /** Has to be stable. True when the text is refused, false again when it is good or the field goes. */
  onRefused?: (name: string, refused: boolean) => void;
  /** The sentence of a refusal, once, for a live region: the focus may have moved on already. */
  onSay?: (sentence: string) => void;
  onFocus?: () => void;
  disabled?: boolean;
  className?: string;
}

interface Edit {
  text: string;
  /** The unit the text was begun in: a number never changes its meaning under the hand. */
  unit: LengthUnit;
  /** `value` when the edit was begun. */
  from: number | null;
  error: string | null;
  /** Committed as it stands and refused: leaving the field does not ask a second time. */
  asked: boolean;
}

/**
 * PRO-V2-14: a length in mm or cm. Stored metres in, metres on the millimetre grid out. "Changed" means that the text differs from the one shown,
 * so a field nobody touched keeps a stored 3855.4 mm. A text that is being edited or was refused keeps its unit and its label until it is good.
 * A new `key` starts over, also when the value is the same.
 */
export function LengthField({ name, label, value, text = '', unit, min, max, onCommit, onDraft, onRefused, onSay, onFocus, disabled, className }: LengthFieldProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? 'tr';

  const read = (typed: string, typedUnit: LengthUnit): { metres: number } | { metres: null; reason: LengthRefusal | 'OUT_OF_RANGE' } => {
    const parsed = parseLength(typed, typedUnit);
    if (!parsed.ok) return { metres: null, reason: parsed.reason === 'TOO_LARGE' ? 'OUT_OF_RANGE' : parsed.reason };
    return parsed.metres >= min && parsed.metres <= max ? { metres: parsed.metres } : { metres: null, reason: 'OUT_OF_RANGE' };
  };
  const sentence = (reason: LengthRefusal | 'OUT_OF_RANGE', typedUnit: LengthUnit) =>
    t(`lengthField.${reason}`, {
      unit: typedUnit,
      example: formatLength(typedUnit === 'mm' ? 3.85 : 3.855, typedUnit, language),
      min: formatLength(min, typedUnit, language),
      max: formatLength(max, typedUnit, language),
    });
  /** What the field shows when nobody edits it; an edit only where there is no good value. */
  const resting = (): Edit | null => {
    if (value !== null) return null;
    const shown = unit === 'mm' && text.trim() !== '' ? `${text} cm` : text;
    const answer = read(shown, unit);
    return { text: shown, unit, from: null, error: answer.metres === null ? sentence(answer.reason, unit) : null, asked: false };
  };

  const [edit, setEdit] = useState<Edit | null>(resting);
  const shownUnit = edit?.unit ?? unit;
  const from = edit ? edit.from : value;
  const original = from === null ? null : formatLength(from, shownUnit, language);
  const refused = edit !== null && edit.error !== null;
  useEffect(() => {
    if (!refused) return;
    onRefused?.(name, true);
    return () => onRefused?.(name, false);
  }, [name, refused, onRefused]);

  const type = (typed: string) => {
    const answer = read(typed, shownUnit);
    if (typed === original) onDraft?.(from, null);
    else onDraft?.(answer.metres, answer.metres === null ? answer.reason : null);
    // An error that is there is kept up to date; a new one waits until the field is left.
    const error = refused && answer.metres === null ? sentence(answer.reason, shownUnit) : null;
    setEdit({ text: typed, unit: shownUnit, from, error, asked: false });
  };
  const commit = (again: boolean) => {
    if (!edit || (edit.asked && !again)) return;
    if (edit.text === original) return setEdit(null);
    const answer = read(edit.text, edit.unit);
    const error = answer.metres === null ? sentence(answer.reason, edit.unit) : onCommit(answer.metres);
    if (error) onSay?.(error);
    setEdit(error ? { ...edit, error, asked: true } : null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commit(true);
    if (event.key === 'Escape' && edit) {
      event.stopPropagation();
      if (edit.from === null) return setEdit(resting());
      onDraft?.(edit.from, null);
      setEdit(null);
    }
  };

  return (
    <Field
      className={className}
      label={label(shownUnit)}
      type="text"
      inputMode={shownUnit === 'mm' ? 'numeric' : 'decimal'}
      autoComplete="off"
      enterKeyHint="done"
      data-refused={refused || undefined}
      error={edit?.error ?? undefined}
      disabled={disabled}
      value={edit?.text ?? original ?? ''}
      onFocus={onFocus}
      onChange={(event) => type(event.target.value)}
      onBlur={() => commit(false)}
      onKeyDown={onKeyDown}
    />
  );
}
