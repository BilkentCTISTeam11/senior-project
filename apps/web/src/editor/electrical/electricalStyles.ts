import { cn } from '../../lib/cn';

/** The looks of the neighbouring panels (light lines, walls), with 44 px targets. */
export const cardClass = 'rounded-xl border border-ink-200 bg-white p-3';
export const secondaryClass = 'min-h-11 w-full rounded-full border border-ink-200 px-4 text-[13px] font-medium disabled:opacity-50';
export const dangerClass = 'min-h-11 w-full rounded-full border border-ink-200 px-4 text-[13px] font-medium text-danger-600';
export const chipClass = (on: boolean) => cn('min-h-11 rounded-full px-4 text-[13px] font-medium disabled:opacity-50', on ? 'bg-ink-950 text-white' : 'border border-ink-200 text-ink-950');
export const selectClass = 'h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-base text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40';
export const noteClass = 'mt-1 block text-xs text-amber-800';
