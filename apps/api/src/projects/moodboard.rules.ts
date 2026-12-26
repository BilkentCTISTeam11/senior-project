import { MoodboardItemKind } from '../generated/prisma/client';
import { cleanText } from './external-product.rules';

/** PRO-V1-24 (docs/tasks/pro/PRO-V1-24-moodboard.md section 4): the limits of a tile's text, also a CHECK of the database. */
export const TEXT_MAX = { [MoodboardItemKind.PHOTO]: 120, [MoodboardItemKind.COLOR]: 60, [MoodboardItemKind.NOTE]: 500 } as const;

/** No control, private-use or unassigned character but the line break. */
const PLAIN = /^[\P{C}\n]*$/u;

/**
 * The text as it is stored: the caption of a picture and the name of a colour are one line, null when empty; a note keeps its line breaks
 * and is never empty. `undefined` when this kind cannot hold it. Characters are counted as the database counts them.
 */
export function tileText(kind: MoodboardItemKind, value: string | null | undefined): string | null | undefined {
  if (kind === MoodboardItemKind.PRODUCT || kind === MoodboardItemKind.EXTERNAL) return value ? undefined : null;
  const note = kind === MoodboardItemKind.NOTE;
  const clean = note ? (value ?? '').split(/\r\n?|\n/).map(cleanText).join('\n').trim() : String(cleanText(value ?? ''));
  if (!clean) return note ? undefined : null;
  return [...clean].length <= TEXT_MAX[kind] && PLAIN.test(clean) ? clean : undefined;
}
