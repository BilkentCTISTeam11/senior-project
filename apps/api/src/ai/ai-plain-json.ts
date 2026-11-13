/**
 * OC-04 04b: reads a plain-JSON answer (a capture call sent without a schema; moved here from the OC-01 spike). The object is
 * the text from the first `{` to the last `}`, parsed; anything else is null. That covers an answer in a ```json fence and
 * prose before or after the object. Known limit: a `}` in prose after the object (or a `{` in prose before it) breaks it,
 * and the answer is then null (`AiInvalidOutputError` with `$:no_json_object`), never a wrong object.
 */
export function jsonOf(answer: string): unknown {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(answer.slice(start, end + 1));
  } catch {
    return null;
  }
}
