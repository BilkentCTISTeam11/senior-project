import { describe, expect, it } from 'vitest';
import { repairJobId } from './index.js';

describe('repairJobId', () => {
  it('keeps the v1 id unchanged, with and without the explicit version', () => {
    expect(repairJobId('child')).toBe('repair-child-heuristic-v1');
    expect(repairJobId('child', 'heuristic-v1')).toBe('repair-child-heuristic-v1');
  });
  it('gives v2 its own id', () => {
    expect(repairJobId('child', 'heuristic-v2')).toBe('repair-child-heuristic-v2');
    expect(repairJobId('child', 'heuristic-v2')).not.toBe(repairJobId('child'));
  });
});
