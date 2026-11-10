import { layoutRelationErrors, LayoutRelationsSchema, seatingArchetypes, withSeatingArchetype, type LayoutInput, type LayoutResult } from '@keyif/scene-engine';

/** Pre-place one validated rigid group, then ask the existing layout port for the rest. No additional AI stage. */
export async function arrangeSeating<T extends { solverInput: LayoutInput; result: LayoutResult }>(
  input: LayoutInput,
  solve: (input: LayoutInput) => Promise<T>,
): Promise<T | null> {
  const relations = LayoutRelationsSchema.safeParse(input.relations);
  if (!relations.success || layoutRelationErrors(input, relations.data).length) return null;
  const candidate = seatingArchetypes(input, { requireFocal: true })[0];
  if (!candidate) return null;
  const next = await solve(withSeatingArchetype(input, candidate));
  if (next.result.status === 'INVALID_INPUT' || next.result.status === 'BASELINE_BLOCKED' || !next.result.validation.ok) return null;
  return { ...next, result: { ...next.result, placed: [...candidate.items, ...next.result.placed] } };
}
