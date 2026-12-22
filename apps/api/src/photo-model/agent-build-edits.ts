/**
 * OC-39 (`sc-5g`): a build given as edits of the last program. A rebuild used to repeat the whole program (7 000 to 8 000 output tokens
 * for the first live chair, four times in one round, and again in each correction) to change a few lines of it. Pure.
 */

/** Edits of one build. More than this is a new program. */
export const BUILD_EDITS_MAX = 40;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const shown = (text: string): string => JSON.stringify(text.length > 80 ? `${text.slice(0, 80)}...` : text);

/**
 * `source` with the edits applied in order, all or none. Each `find` must stand exactly once in the program as the edits before it
 * left it, so that no edit lands where the agent did not mean it.
 */
export function applyBuildEdits(source: string, raw: unknown): { code: string } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'edits needs a list of {find, replace}.' };
  if (raw.length > BUILD_EDITS_MAX) return { error: `More than ${BUILD_EDITS_MAX} edits; send the whole program in code.` };
  let code = source;
  const wrong: string[] = [];
  for (const [i, edit] of raw.entries()) {
    if (!isRecord(edit) || typeof edit.find !== 'string' || edit.find === '' || typeof edit.replace !== 'string') return { error: `Edit ${i + 1} needs find (not empty) and replace, both strings.` };
    const at = code.indexOf(edit.find);
    if (at < 0) wrong.push(`edit ${i + 1}: ${shown(edit.find)} is not in the program`);
    else if (code.indexOf(edit.find, at + 1) >= 0) wrong.push(`edit ${i + 1}: ${shown(edit.find)} stands there more than once; give more of the line`);
    else code = code.slice(0, at) + edit.replace + code.slice(at + edit.find.length);
  }
  if (wrong.length > 0) return { error: `Nothing was changed or built: ${wrong.join('; ')}. The edits apply to the last program that was built.` };
  return code === source ? { error: 'The edits change nothing.' } : { code };
}
