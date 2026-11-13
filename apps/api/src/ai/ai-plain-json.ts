/**
 * OC-04 04b: reads a plain-JSON answer (a capture call sent without a schema; moved here from the OC-01 spike). The object is
 * the text from the first `{` to the last `}`, parsed; when that fails, null. That covers an answer in a ```json fence and prose
 * before or after the object. An object wrapped in an array (`[` is the last non-blank character before the first `{`) is not an
 * object answer and is null.
 *
 * It does NOT guarantee the intended object: prose that quotes an example object (`e.g. {"value": 0}`) and then answers without
 * one returns the example, and other well-formed text between the first `{` and the last `}` can parse to something unintended.
 * The caller's `parse` (the feature's own validation) is the only guard against a well-formed but unintended object. A brace in
 * prose around a real answer usually makes the slice unparseable, and the answer is then null (`$:no_json_object`).
 */
export function jsonOf(answer: string): unknown {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  if (answer.slice(0, start).trimEnd().endsWith('[')) return null;
  try {
    return JSON.parse(answer.slice(start, end + 1));
  } catch {
    return null;
  }
}
