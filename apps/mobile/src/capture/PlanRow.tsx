import type { ReactNode } from 'react';
import { View } from 'react-native';
import { colors, radii } from '../theme';

/** What the review hands each list so its rows and the plan's marks share a number and a highlight. */
export interface PlanRows {
  /** By list index (`input.openings` / `input.capturedObjects`); by id for interior-wall openings. */
  openings: readonly number[];
  objects: readonly number[];
  interior: Readonly<Record<string, number>>;
  /** The number highlighted on the plan. */
  marked: number | null;
  /** A row's native node, for scrolling to it. */
  register: (n: number, node: View | null) => void;
}

/** "3 · Koltuk" on screen, "3, Koltuk" for a screen reader. Without a number both are the text itself. */
export const numbered = (n: number | undefined, text: string) => n === undefined ? text : `${n} · ${text}`;
export const spokenNumbered = (n: number | undefined, text: string) => n === undefined ? text : `${n}, ${text}`;

/** Wraps a row so the plan can scroll to it; the marked one gets a tinted frame (drawn always, so nothing shifts). */
export function PlanRow({ n, rows, children }: { n: number | undefined; rows: PlanRows | undefined; children: ReactNode }) {
  if (n === undefined || !rows) return children;
  const marked = rows.marked === n;
  return <View testID={`plan-row-${n}`} collapsable={false} ref={(node) => rows.register(n, node)}
    style={{ borderWidth: 2, borderColor: marked ? colors.copper[600] : 'transparent', backgroundColor: marked ? colors.copper[100] : undefined, borderRadius: radii.card }}>
    {children}
  </View>;
}
