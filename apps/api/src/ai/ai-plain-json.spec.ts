import { describe, expect, it } from 'vitest';
import { jsonOf } from './ai-plain-json';
import { NO_JSON_OBJECT_ISSUE } from './ai-parse-diagnostics';

describe('jsonOf (OC-04 04b, moved from the OC-01 spike)', () => {
  it('reads a bare object, a fenced one and one with prose before and after', () => {
    expect(jsonOf('{"score": 80, "revised": null}')).toEqual({ score: 80, revised: null });
    expect(jsonOf('Here it is:\n```json\n{"a": {"b": [1, 2]}}\n```\nDone.')).toEqual({ a: { b: [1, 2] } });
    expect(jsonOf('```\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(jsonOf('  \n{"a":1}')).toEqual({ a: 1 });
    // A `[` earlier in the prose is not a wrapper: only the last non-blank character before the first `{` counts.
    expect(jsonOf('Notes [1]: here it is {"a": [1]}')).toEqual({ a: [1] });
  });
  it('is null without an object, for a cut-off object and for a top-level array', () => {
    expect(jsonOf('no object here')).toBeNull();
    expect(jsonOf('')).toBeNull();
    expect(jsonOf('{"cut": [1, 2')).toBeNull();
    expect(jsonOf('} before {')).toBeNull();
    expect(jsonOf('[1, 2]')).toBeNull();
  });
  it('is null for an object wrapped in an array (an array is not an object answer)', () => {
    expect(jsonOf('[{"value":1}]')).toBeNull();
    expect(jsonOf('[\n  {"value":1},\n  {"value":2}\n]')).toBeNull();
    expect(jsonOf('```json\n[ {"value":1} ]\n```')).toBeNull();
  });
  it('known limit: it can return a well-formed but unintended object; only the caller\'s parse guards against that', () => {
    // Prose that quotes an example object and then gives no object: the example is returned.
    expect(jsonOf('The format is {"value": 0}. I could not read the photo.')).toEqual({ value: 0 });
  });
  it('known limit: a brace in prose after the object usually makes the slice unparseable, and the answer is null', () => {
    expect(jsonOf('{"a":1}\nNote: use {curly} braces.')).toBeNull();
  });
  it('the issue code for "no object" is a fixed, value-free string', () => {
    expect(NO_JSON_OBJECT_ISSUE).toBe('$:no_json_object');
  });
});
