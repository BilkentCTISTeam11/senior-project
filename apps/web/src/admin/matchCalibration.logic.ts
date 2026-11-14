import { type CalibrationCandidate, type CalibrationLabel, type CalibrationTask } from './matchCalibration.api';

/** M9-4 P1d: the keyboard map, the order of a labelling session and the display helpers of the calibration page (pure, unit-tested). */
export type KeyAction =
  | { type: 'focus'; index: number }
  | { type: 'label'; label: Exclude<CalibrationLabel, 'SKIP'> }
  | { type: 'skip' }
  | { type: 'undo' }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'help' };

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  /** Held-down key (auto-repeat): never labels, skips or undoes. */
  repeat?: boolean;
  target?: unknown;
}

/** A field the owner may be typing in: shortcuts never fire there. */
export function isTypingTarget(target: unknown): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  const tag = el?.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable === true;
}

/** The shortcut of a key press, or null. `A` aynı, `B` benzer, `F` farklı, `S` atla, `Z`/Backspace geri al, `1`-`3` aday, `J`/`K` and the arrows task, `?` help. */
export function keyAction(e: KeyLike): KeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || isTypingTarget(e.target)) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // a held key must never label a run of objects: only navigation may repeat
  if (e.repeat && !['j', 'k', 'ArrowRight', 'ArrowLeft'].includes(k)) return null;
  if (k >= '1' && k <= '3') return { type: 'focus', index: Number(k) - 1 };
  switch (k) {
    case 'a': return { type: 'label', label: 'SAME' };
    case 'b': return { type: 'label', label: 'SIMILAR' };
    case 'f': return { type: 'label', label: 'DIFFERENT' };
    case 's': return { type: 'skip' };
    case 'z':
    case 'Backspace': return { type: 'undo' };
    case 'j':
    case 'ArrowRight': return { type: 'next' };
    case 'k':
    case 'ArrowLeft': return { type: 'prev' };
    case '?': return { type: 'help' };
    default: return null;
  }
}

/** The next candidate without a label after `from` (wrapping once), or null when every candidate has one. */
export function nextUnlabelled(candidates: readonly CalibrationCandidate[], from: number): number | null {
  const n = candidates.length;
  for (let step = 1; step <= n; step++) {
    const i = (from + step) % n;
    if (candidates[i]!.label === null) return i;
  }
  return null;
}

/** The task with one candidate's label replaced (`null` clears it). */
export function withLabel(task: CalibrationTask, productId: string, label: CalibrationLabel | null): CalibrationTask {
  return { ...task, candidates: task.candidates.map((c) => (c.productId === productId ? { ...c, label } : c)) };
}

/** Skip the whole object: every candidate that has no label becomes SKIP (the labelled ones stay). */
export function skipRest(task: CalibrationTask): { task: CalibrationTask; entries: { productId: string; label: 'SKIP' }[] } {
  const entries = task.candidates.filter((c) => c.label === null).map((c) => ({ productId: c.productId, label: 'SKIP' as const }));
  return { task: { ...task, candidates: task.candidates.map((c) => (c.label === null ? { ...c, label: 'SKIP' as const } : c)) }, entries };
}

export const formatScore = (v: number | null | undefined): string => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(2) : '–');
export const formatPercent = (v: number | null | undefined): string => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 100)} %` : '–');

/** "{w} × {d} × {h} cm" of a box in metres. */
export function formatBoxCm(box: { w: number; d: number; h: number } | null): string {
  return box ? `${Math.round(box.w * 100)} × ${Math.round(box.d * 100)} × ${Math.round(box.h * 100)} cm` : '–';
}

/** "+3 / −2 / 0 cm" per axis of a size delta (centimetres, signed). */
export function formatDeltaCm(d: { w: number; d: number; h: number } | null): string {
  if (!d) return '–';
  const f = (v: number) => (v > 0 ? `+${Math.round(v)}` : v < 0 ? `−${Math.abs(Math.round(v))}` : '0');
  return `${f(d.w)} / ${f(d.d)} / ${f(d.h)} cm`;
}

/** Counts of the tasks by state (open: a candidate without a label; skipped: every label SKIP; done: the rest). */
export function stateCounts(tasks: readonly CalibrationTask[]): { open: number; done: number; skipped: number } {
  const out = { open: 0, done: 0, skipped: 0 };
  for (const t of tasks) {
    if (t.candidates.some((c) => c.label === null)) out.open++;
    else if (t.candidates.every((c) => c.label === 'SKIP')) out.skipped++;
    else out.done++;
  }
  return out;
}
