/**
 * OC-39 (`sc-5g`): a build given as edits of the last program. A rebuild used to repeat the whole program (7 000 to 8 000 output tokens
 * for the first live chair, four times in one round, and again in each correction) to change a few lines of it. Pure.
 */

import { isCalculation } from './agent-run-control';

/** Edits of one build. More than this is a new program. */
export const BUILD_EDITS_MAX = 40;

export interface SentProgram { source: string; language: 'python' | 'forma' }

/**
 * The last program the agent sent, read from its conversation: whole ones and edits in order, a build that failed or that a gate refused
 * too (the agent means that one when it edits). A calculation prints no model and is passed over; edits that did not apply changed
 * nothing. `base`: a correction's first program is the version it corrects. `sc-5g` never takes anything out of a conversation.
 */
export function programSent(messages: readonly { role: string; content: readonly unknown[] }[], base: SentProgram | null): SentProgram | null {
  let last = base;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== 'tool_use' || block.name !== 'build' || !isRecord(block.input)) continue;
      const { language, code, edits } = block.input;
      if (language !== 'python' && language !== 'forma') continue;
      if (typeof code === 'string' && code.trim() !== '') { if (!isCalculation(language, code)) last = { source: code, language }; continue; }
      if (edits === undefined || !last || last.language !== language) continue;
      const made = applyBuildEdits(last.source, edits);
      if ('code' in made) last = { source: made.code, language };
    }
  }
  return last;
}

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
  if (wrong.length > 0) return { error: `Nothing was changed or built: ${wrong.join('; ')}. The edits apply to the last program you sent.` };
  return code === source ? { error: 'The edits change nothing.' } : { code };
}
