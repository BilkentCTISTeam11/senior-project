import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { sha256 } from '@keyif/catalog-manifest';
import {
  fixtureProvenance,
  parseHandoff,
  SAM_LICENCES,
  samProvenance,
} from './descriptor-provenance.js';

const section = (...bullets: string[]) =>
  Buffer.from(
    ['# H', '', '## Conventions verified', '', ...bullets, '', '## Later', '- x'].join('\n'),
  );
const abo = '- ABO GLBs: metres, glTF Y-up, front +Z, floor items bottom-centre at origin; wall';
const renoda = '- Fixtures and SAM 3D: metres, front +Z (glTF), floor items bottom-centre';

describe('handoff attestations', () => {
  it('quotes the two convention bullets verbatim (wrapped lines joined) and hashes the exact bytes', () => {
    const bytes = section(abo, '  items centred on the back face.', renoda);
    expect(parseHandoff(bytes)).toEqual({
      sha256: sha256(bytes),
      abo: 'ABO GLBs: metres, glTF Y-up, front +Z, floor items bottom-centre at origin; wall items centred on the back face.',
      renoda: 'Fixtures and SAM 3D: metres, front +Z (glTF), floor items bottom-centre',
    });
  });

  it.each([
    ['no section', Buffer.from('# H\n- ABO GLBs: front +Z\n- Fixtures and SAM 3D: front +Z')],
    ['missing fixture bullet', section(abo)],
    ['no front +Z', section(abo, '- Fixtures and SAM 3D: metres, front -Z')],
    ['duplicate bullet', section(abo, abo, renoda)],
    ['private path', section(abo, `${renoda} see ~/seed-fixtures/out`)],
  ])('fails closed on %s', (_label, bytes) => {
    expect(() => parseHandoff(bytes)).toThrow('handoff_conventions_missing');
  });

  const realHandoff = new URL(
    '../../../../docs/tasks/catalog/CV2-03-assets-handoff.md',
    import.meta.url,
  );
  it.skipIf(!existsSync(realHandoff))('parses the real CV2-03 handoff read-only', () => {
    const url = realHandoff;
    const parsed = parseHandoff(readFileSync(url));
    expect(parsed.abo).toMatch(/^ABO GLBs: metres, glTF Y-up, front \+Z/);
    expect(parsed.renoda).toMatch(/^Fixtures and SAM 3D: metres, front \+Z/);
  });

  it('never fabricates fixture or SAM licence values outside the reviewed vocabulary', () => {
    const handoff = parseHandoff(section(abo, renoda));
    expect(() => fixtureProvenance(handoff, 'CC0')).toThrow('unknown_fixture_licence');
    const source = {
      photo: 'https://example.test/p.jpg',
      licence: 'CC-BY-4.0',
      author: 'Amazon.com',
      generator: 'fal-ai/sam-3/3d-objects',
    };
    expect(samProvenance(handoff, source).modelProvenance.licence).toMatchObject({
      id: 'CC-BY-4.0',
      author: 'Amazon.com',
      sourceUrl: 'https://example.test/p.jpg',
      changes: '3D model generated with fal-ai/sam-3/3d-objects',
    });
    expect(SAM_LICENCES).toEqual(['CC-BY-4.0', 'CC-BY-2.0']);
    for (const licence of ['All rights reserved', 'CC0-1.0', 'CC-BY-SA-4.0'])
      expect(() => samProvenance(handoff, { ...source, licence })).toThrow('unknown_sam_licence');
    for (const generator of ['fal-ai/other', 'fal-ai/sam-3/3d-objects-v2', 'SAM3D'])
      expect(() => samProvenance(handoff, { ...source, generator })).toThrow(
        'unknown_sam_generator',
      );
    expect(
      samProvenance(handoff, {
        ...source,
        generator: 'fal-ai/sam-3/3d-objects (Meta SAM License, fal commercial use)',
      }).modelProvenance.generator.endpoint,
    ).toBe('fal-ai/sam-3/3d-objects');
  });
});
