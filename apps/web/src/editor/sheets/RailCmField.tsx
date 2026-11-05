import { useRef, useState } from 'react';
import { Field } from '../../components/ui/Field';

/** A rail measure in cm, exactly as stored (to the mm: a clamped height can be e.g. 232.5). */
export const railCm = (m: number) => String(Math.round(m * 1000) / 10);

/**
 * 57-D: a cm field for a curtain rail's length or height. Enter or blur commits the draft being
 * typed (only it: the draft lives in a ref, so a later unrelated click never commits a stale one);
 * Escape drops the draft, shows the stored value again and leaves the field without committing.
 */
export function RailCmField({
  label,
  metres,
  min,
  onCommit,
  testId,
}: {
  label: string;
  metres: number;
  min: string;
  onCommit: (metres: number) => void;
  testId?: string;
}) {
  const [draft, setDraftState] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const setDraft = (value: string | null) => {
    draftRef.current = value;
    setDraftState(value);
  };
  const commit = () => {
    const value = draftRef.current;
    setDraft(null);
    if (value !== null && value.trim() !== '' && Number.isFinite(Number(value))) onCommit(Number(value) / 100);
  };
  return (
    <Field
      className="min-w-0 flex-1"
      label={label}
      type="number"
      inputMode="decimal"
      min={min}
      data-testid={testId}
      value={draft ?? railCm(metres)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}
