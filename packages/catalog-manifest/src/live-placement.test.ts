import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import {
  anchorsOutside,
  CategoryRolesSchema,
  expectedLiveRules,
  LIVE_RULE_NARROWINGS,
  type CategoryRoles,
  type PlacementAnchor,
} from './index';

const load = (name: string): CategoryRoles =>
  CategoryRolesSchema.parse(JSON.parse(readFileSync(resolve(__dirname, '../data', name), 'utf8')));
const bulk = load('category-roles-bulk-r1.json');
const repository = load('category-roles.json');
const rules = expectedLiveRules(bulk);

describe('CV2-05f3a expected live placement rules (pure)', () => {
  it('has a rule for every object and opening category and none for materials', () => {
    expect(rules.size).toBe(93);
    for (const [slug, role] of Object.entries(bulk))
      expect(rules.has(slug), slug).toBe(role.role !== 'material');
  });

  it('holds the widened sets for the four 05f3a categories, in the widened order', () => {
    const allowed = (slug: string) => [...rules.get(slug)!.allowed];
    expect(allowed('klima')).toEqual(['WALL', 'FLOOR']);
    expect(allowed('dolap')).toEqual(['FLOOR', 'WALL']);
    expect(allowed('vantilator')).toEqual(['FLOOR', 'SURFACE']);
    expect(allowed('vazo-obje')).toEqual(['SURFACE', 'FLOOR', 'WALL']);
    for (const slug of ['klima', 'dolap', 'vantilator', 'vazo-obje'])
      expect(rules.get(slug)!.default).toBe(repository[slug]!.defaultMount.toUpperCase());
  });

  it('keeps the two CV2-12a narrowings narrower than the repository table', () => {
    expect([...rules.get('yatak-basligi')!.allowed]).toEqual(['FLOOR']);
    expect([...rules.get('televizyon')!.allowed]).toEqual(['WALL', 'SURFACE']);
    expect(rules.get('televizyon')!.default).toBe('SURFACE');
    expect(repository['yatak-basligi']!.mounts).toEqual(['wall', 'floor']);
    expect(Object.keys(LIVE_RULE_NARROWINGS)).toEqual(['yatak-basligi', 'televizyon']);
  });

  it('every other category equals the repository table (default included)', () => {
    for (const [slug, rule] of rules) {
      if (
        slug in LIVE_RULE_NARROWINGS ||
        ['klima', 'dolap', 'vantilator', 'vazo-obje'].includes(slug)
      )
        continue;
      expect([...rule.allowed], slug).toEqual(repository[slug]!.mounts.map((m) => m.toUpperCase()));
    }
  });
});

describe('CV2-05f3a anchorsOutside (pure)', () => {
  const anchor = (
    category: string,
    mount: string,
    id = `${category}-${mount}`,
  ): PlacementAnchor => ({ category, mount, id });

  it('accepts the 19 widening-dependent mounts and counts nothing outside', () => {
    const widening = [
      ...Array.from({ length: 8 }, (_, i) => anchor('klima', 'floor', `k${i}`)),
      ...Array.from({ length: 4 }, (_, i) => anchor('vazo-obje', 'wall', `vw${i}`)),
      ...Array.from({ length: 4 }, (_, i) => anchor('vantilator', 'surface', `vs${i}`)),
      ...Array.from({ length: 2 }, (_, i) => anchor('dolap', 'wall', `dw${i}`)),
      anchor('vazo-obje', 'floor', 'vf'),
    ];
    expect(widening).toHaveLength(19);
    const report = anchorsOutside(widening, rules);
    expect(report.checked).toBe(19);
    expect(report.outside).toEqual([]);
    expect(report.checkedByCategoryAnchor).toMatchObject({
      'klima|FLOOR': 8,
      'vazo-obje|WALL': 4,
      'vazo-obje|FLOOR': 1,
    });
  });

  it('catches an anchor the narrowing removed, a missing rule and an unknown category', () => {
    const report = anchorsOutside(
      [
        anchor('yatak-basligi', 'wall'),
        anchor('televizyon', 'floor'),
        anchor('televizyon', 'surface'),
        anchor('boya', 'wall'),
        anchor('does-not-exist', 'floor'),
        anchor('klima', 'ceiling'),
        anchor('klima', 'WALL'),
      ],
      rules,
    );
    expect(report.outside.map((a) => a.id)).toEqual([
      'yatak-basligi-wall',
      'televizyon-floor',
      'boya-wall',
      'does-not-exist-floor',
      'klima-ceiling',
    ]);
    expect(report.outsideByCategoryAnchor).toEqual({
      'boya|WALL': 1,
      'does-not-exist|FLOOR': 1,
      'klima|CEILING': 1,
      'televizyon|FLOOR': 1,
      'yatak-basligi|WALL': 1,
    });
  });

  it('against the unwidened repository table the 19 anchors are outside (the check detects a missing migration)', () => {
    const unwidened = new Map([...expectedLiveRules(repository)]);
    const report = anchorsOutside(
      [
        anchor('klima', 'floor'),
        anchor('dolap', 'wall'),
        anchor('vantilator', 'surface'),
        anchor('vazo-obje', 'wall'),
        anchor('vazo-obje', 'floor'),
      ],
      unwidened,
    );
    expect(report.outside).toHaveLength(5);
  });

  it('scales: a synthetic 5,000-anchor set is one pass', () => {
    const slugs = [...rules.keys()];
    const set: PlacementAnchor[] = [];
    for (let i = 0; i < 5000; i++) {
      const slug = slugs[i % slugs.length]!;
      set.push({ category: slug, mount: rules.get(slug)!.default.toLowerCase(), id: `a${i}` });
    }
    const started = performance.now();
    const report = anchorsOutside(set, rules);
    expect(performance.now() - started).toBeLessThan(perfBudget(500));
    expect(report.checked).toBe(5000);
    expect(report.outside).toEqual([]);
  });
});
