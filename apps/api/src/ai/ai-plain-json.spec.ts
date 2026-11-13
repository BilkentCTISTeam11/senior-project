import { describe, expect, it } from 'vitest';
import { jsonOf } from './ai-plain-json';
import { NO_JSON_OBJECT_ISSUE } from './ai-parse-diagnostics';

describe('jsonOf (OC-04 04b, moved from the OC-01 spike)', () => {
  it('reads a bare object, a fenced one and one with prose before and after', () => {
    expect(jsonOf('{"score": 80, "revised": null}')).toEqual({ score: 80, revised: null });
    expect(jsonOf('Here it is:\n```json\n{"a": {"b": [1, 2]}}\n```\nDone.')).toEqual({ a: { b: [1, 2] } });
    expect(jsonOf('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  it('is null without an object, for a cut-off object and for a top-level array', () => {
    expect(jsonOf('no object here')).toBeNull();
    expect(jsonOf('')).toBeNull();
    expect(jsonOf('{"cut": [1, 2')).toBeNull();
    expect(jsonOf('} before {')).toBeNull();
    expect(jsonOf('[1, 2]')).toBeNull();
  });
  it('known limit: a brace in prose after the object makes it null, never a wrong object', () => {
    expect(jsonOf('{"a":1}\nNote: use {curly} braces.')).toBeNull();
  });
  it('the issue code for "no object" is a fixed, value-free string', () => {
    expect(NO_JSON_OBJECT_ISSUE).toBe('$:no_json_object');
  });
});
