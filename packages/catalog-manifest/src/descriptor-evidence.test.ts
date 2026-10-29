import { describe, expect, it } from 'vitest';
import { ProcessedFactsSchema, ScaleEvidenceInputSchema } from './schema';

describe('descriptor source metadata and generator evidence', () => {
  it('preserves an unapproved processing target separately from the scale basis', () => {
    const result = ProcessedFactsSchema.parse({
      modelId: 'synthetic-sam',
      status: 'ok',
      facts: {
        sourceMetadata: { targetM: [1, 2, 3], mount: 'wall' },
        sourcePhotos: [
          {
            sourceUrl: 'https://example.test/source.jpg',
            licenceId: 'CC-BY-2.0',
            author: 'Artist',
          },
        ],
      },
    });
    expect(result.facts.sourceMetadata).toEqual({ targetM: [1, 2, 3], mount: 'wall' });
    expect(result.facts.scaleBasis).toBeUndefined();
  });

  it('retains raw generator parameters and declared dimensions without replacing normalized evidence values', () => {
    const values = { width: 0.6, depth: 0.4, height: 0.8 };
    const row = {
      source: 'renoda-fixture',
      modelId: 'synthetic',
      values,
      params: { width: 0.6, depth: 0.4, height: 0.8, color: '#fff' },
      declaredDimensions: { width: 0.61, depth: 0.41, height: 0.81 },
    };
    const result = ScaleEvidenceInputSchema.parse({
      schemaVersion: 1,
      kind: 'generator_params',
      records: [row],
    });
    expect(result.records[0]).toEqual(row);
    expect(
      ScaleEvidenceInputSchema.safeParse({
        schemaVersion: 1,
        kind: 'approved_nominal',
        records: [row],
      }).success,
    ).toBe(false);
  });
});
