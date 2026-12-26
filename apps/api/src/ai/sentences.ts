/** Closing marks that may follow the end of a sentence: `**Bütçen ne?**`, `(...?)`. */
const CLOSING = `[*_)"'”’»\\]]*`;
const END = new RegExp(`[.!?…？]+${CLOSING}(?=\\s|$)|\\n`, 'gu');
/** A list marker on its own ("1.", "2)") belongs to the text after it. */
const MARKER = /^\s*(?:\d{1,2}[.)]|[-*•])\s*$/u;

/** The sentences of a text with the space around them; joined again they are the text. A point inside a number or a link ends nothing. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  const push = (to: number) => {
    if (to <= from) return;
    const piece = text.slice(from, to);
    if (out.length && MARKER.test(out.at(-1)!) && !out.at(-1)!.endsWith('\n')) out[out.length - 1] += piece;
    else out.push(piece);
    from = to;
  };
  for (const match of text.matchAll(END)) {
    const end = match.index + match[0].length;
    push(end + /^[^\S\n]*/u.exec(text.slice(end))![0].length);
  }
  push(text.length);
  return out;
}

const QUESTION = new RegExp(`[?？][!?]*${CLOSING}\\s*$`, 'u');
export const isQuestion = (sentence: string): boolean => QUESTION.test(sentence);
