import { rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { validateScene } from '../../validation';
import { DESIGN_STANDARDS } from '../designStandards';
import { item, PRODUCTS, scene } from '../graph/kit.fixture';
import { OBJECTIVE_CONFIG } from '../graph/objective.config';
import { ROLE_REGISTRY } from '../graph/registry';
import { RELATION_TEMPLATES, resolveDSPath } from '../graph/templates';
import { resolveBound, resolveNumber, type TierGeometry } from '../graph/tiers';
import type { RelationTemplate, Role } from '../graph/types';
import { compileDesignKnowledge, DESIGN_KNOWLEDGE_V1 as knowledge } from './catalog';

const replace = (id: string, change: Partial<RelationTemplate>) =>
  RELATION_TEMPLATES.map((template) => template.id === id ? { ...template, ...change } : template);

const angleId = 'faces:viewer>focal';
const coffeeId = 'distanceBand:seat>coffee';
const tvId = 'distanceBand:viewer>focal';

const geometrySamples: readonly TierGeometry[] = [
  { tv: {}, tuck: { tucks: true, chairDepthM: 0.5, tableHeightM: 0.75 } },
  { tv: { screenWidthM: 1.4, availableDepthM: 1.8 }, tuck: { tucks: true, chairDepthM: 0.5, tableHeightM: 0.75, lateralSlackM: 0.02 } },
];

function numericLeaves(branch: object, prefix = ''): string[] {
  return Object.entries(branch).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'number' ? [path] : numericLeaves(value, path);
  });
}

function expectDeepFrozen(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) expectDeepFrozen(child);
}

describe('design knowledge v1', () => {
  it('preserves the ordered template definitions, standards, roles and objective data', () => {
    const relations = knowledge.rules.filter((rule) => rule.kind === 'relation');
    expect(relations.map((rule) => rule.template)).toStrictEqual(RELATION_TEMPLATES);
    expect(knowledge.standards).toStrictEqual(DESIGN_STANDARDS);
    expect(knowledge.roleRegistry).toStrictEqual(ROLE_REGISTRY);
    expect(knowledge.objective).toStrictEqual(OBJECTIVE_CONFIG);
    expect(knowledge.standards.coffeeTable.gapM.hard[1]).toBe(Infinity);
    expect(knowledge.objective.worseEps.bool).toBe(Infinity);
    expect(knowledge.relationFamilyFallback).toBe('extra');
    for (const rule of relations) expect(rule.family).toBe(OBJECTIVE_CONFIG.familyOf[rule.id]);
    for (const rule of knowledge.rules) expect(knowledge.rulesById[rule.id]).toBe(rule);
    expect(Object.keys(knowledge.rulesById)).toHaveLength(knowledge.rules.length);
    expect(knowledge.rulesById.unknownRule).toBeUndefined();
    expect(knowledge.rulesById.constructor).toBeUndefined();
  });

  it('matches each template tier to its original classification and resolved limits', () => {
    for (const template of RELATION_TEMPLATES) {
      const rule = knowledge.rulesById[template.id]!;
      for (const [name, classification] of [['floor', 'floor'], ['preferred', 'comfort'], ['aesthetic', 'aesthetic']] as const) {
        const raw = template.tiers[name];
        const tier = rule.tiers[name];
        if (!raw) {
          expect(tier, `${template.id}.${name}`).toBeUndefined();
          continue;
        }
        expect(tier?.classification).toBe(classification);
        const threshold = tier!.threshold;
        if ('computed' in raw) {
          expect(threshold).toEqual({ kind: 'computed', unit: template.unit, computed: raw.computed });
          if (threshold.kind !== 'computed') throw new Error(`Expected computed threshold for ${template.id}`);
          for (const geometry of geometrySamples) {
            expect(resolveBound({ computed: threshold.computed }, geometry)).toEqual(resolveBound(raw, geometry));
          }
        } else if (template.id === 'inFrontOf:anchor>coffee') {
          expect(threshold).toEqual({
            kind: 'scene-bound', unit: 'm', computed: 'coffeeAlong', inclusive: false, min: resolveBound(raw).min,
          });
        } else {
          expect(threshold).toEqual({ kind: 'bound', unit: template.unit, bound: resolveBound(raw) });
        }
      }
      if (template.tiers.target === undefined) expect(rule.tiers.target).toBeUndefined();
      else {
        expect(rule.tiers.target).toMatchObject({
          classification: 'target',
          threshold: {
            kind: 'target', value: resolveNumber(template.tiers.target),
            unit: template.id === tvId ? 'screenDiagonal' : template.unit,
          },
        });
      }
    }
  });

  it('covers every standard leaf exactly once and resolves all provenance and standard references', () => {
    const coverage = { ...knowledge.standardCoverage, ...knowledge.operationalStandards };
    const paths = [...Object.keys(knowledge.standardCoverage), ...Object.keys(knowledge.operationalStandards)].sort();
    expect(paths).toEqual(numericLeaves(DESIGN_STANDARDS).sort());
    const sources = new Set(knowledge.sources.map((source) => source.id));
    expect(sources.size).toBe(knowledge.sources.length);
    expect(new Set(knowledge.sources.map((source) => source.kind))).toEqual(new Set(['internal', 'provisional', 'definitional']));
    for (const source of knowledge.sources) expect(source.locator).toMatch(/^(?:layout\/|validation\.ts#)/);
    for (const path of paths) {
      const row = coverage[path]!;
      expect(row.path).toBe(path);
      expect(row.value).toBe(resolveDSPath(path));
      expect(row.provenanceId).toBe(knowledge.operationalStandards[path] ? 'operations' : 'standards');
      for (const id of row.ruleIds) expect(knowledge.rulesById[id], id).toBeDefined();
    }
    for (const rule of knowledge.rules) {
      expect(sources.has(rule.provenanceId)).toBe(true);
      for (const part of [rule, ...Object.values(rule.tiers)]) {
        expect(sources.has(part.provenanceId)).toBe(true);
        for (const ref of part.standardPaths) {
          const leaves = paths.filter((path) => path === ref || path.startsWith(`${ref}.`));
          expect(leaves.length, ref).toBeGreaterThan(0);
          for (const path of leaves) expect(coverage[path]?.ruleIds, path).toContain(rule.id);
        }
      }
    }
    expect(knowledge.standardCoverage['dining.chairFacing.preferredMinCos']?.ruleIds).toContain('faces:diningSeat>table');
    expect(knowledge.standardCoverage['tvViewing.distanceInDiagonals.preferred.1']?.ruleIds).toEqual([tvId]);
    expect(knowledge.operationalStandards['tvViewing.solverBandM.floor.0']?.ruleIds).toEqual([]);
  });

  it('describes validator severity separately and exposes the actual opening clearance default', () => {
    const opening = knowledge.rulesById['safety:opening-access'];
    const geometry = knowledge.rulesById['safety:geometry'];
    if (opening?.kind !== 'safety' || opening.id !== 'safety:opening-access' || geometry?.kind !== 'safety') {
      throw new Error('Expected separate opening access and geometry safety descriptors');
    }
    for (const rule of [opening, geometry]) {
      expect(rule.validator).toBe('validateScene');
      expect(rule.tiers).toEqual({
        hard: expect.objectContaining({ category: 'safety', classification: 'hard', threshold: { kind: 'validator', unit: 'bool', max: 0, issueSeverity: 'BLOCK' } }),
        advisory: expect.objectContaining({ category: 'safety', classification: 'advisory', threshold: { kind: 'validator', unit: 'bool', max: 0, issueSeverity: 'WARNING' } }),
      });
    }
    expect([...opening.issueCodes, ...geometry.issueCodes]).toHaveLength(new Set([...opening.issueCodes, ...geometry.issueCodes]).size);
    const room: RoomDocument = {
      schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
      floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.7,
      openings: [{ id: 'entrance', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'OUTWARD_LEFT' }],
      capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    };
    const layout = scene([item('sofa', 'sofa', 1.2, 0.8)]);
    const width = opening.walkwayWidth;
    for (const override of [undefined, 0.7]) {
      const options = override === undefined ? {} : { [width.option]: override };
      const issue = validateScene(room, layout, PRODUCTS, options).issues.find((entry) => entry.code === 'DOOR_CLEARANCE');
      expect(issue?.severity).toBe('WARNING');
      expect(issue?.details?.[width.issueDetailKey]).toBe(override ?? width.defaultValue);
    }
  });

  it('pins the digest and ignores object insertion order while preserving template order', () => {
    expect(knowledge.id).toBe('v1');
    expect(knowledge.hash).toBe('67fe2476');
    const reverseRegistry = Object.fromEntries(Object.entries(ROLE_REGISTRY).reverse());
    expect(compileDesignKnowledge({ roleRegistry: reverseRegistry, sources: [...knowledge.sources].reverse() }).hash).toBe(knowledge.hash);
    expect(compileDesignKnowledge({ templates: [...RELATION_TEMPLATES].reverse() }).hash).not.toBe(knowledge.hash);
    const updates = replace(angleId, { tiers: { floor: { max: 31 } } });
    expect(compileDesignKnowledge({ templates: updates }).hash).not.toBe(knowledge.hash);
    expect(compileDesignKnowledge({ objective: { ...OBJECTIVE_CONFIG, worseEps: { ...OBJECTIVE_CONFIG.worseEps, bool: 1 } } }).hash)
      .not.toBe(knowledge.hash);
  });

  it('deep-freezes copied data without freezing compiler inputs', () => {
    expectDeepFrozen(knowledge);
    const mutable = { ...RELATION_TEMPLATES[0]!, tiers: { ...RELATION_TEMPLATES[0]!.tiers } };
    const fresh = compileDesignKnowledge({ templates: [mutable, ...RELATION_TEMPLATES.slice(1)] });
    mutable.tiers.floor = { max: 12 };
    expect(fresh.rulesById[mutable.id]).toStrictEqual(knowledge.rulesById[mutable.id]);
    expect(Object.isFrozen(mutable)).toBe(false);
    expect(Object.isFrozen(mutable.tiers)).toBe(false);
  });
});

describe('design knowledge compiler validation', () => {
  it('rejects conflicting ids and IDs unsafe for the graph', () => {
    expect(() => compileDesignKnowledge({ templates: [...RELATION_TEMPLATES, RELATION_TEMPLATES[0]!] })).toThrow(/duplicate id/);
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { id: 'faces:viewer@focal' }) })).toThrow(/printable ASCII/);
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { primitive: 'near' }) })).toThrow(/primitive prefix/);
  });

  it('rejects unknown roles, unresolved role classes and inconsistent measure units', () => {
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { source: { role: 'invalid' as Role } }) })).toThrow(/unknown role/);
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { source: { role: 'viewerSeat', supportClass: ['coffee'] } }) }))
      .toThrow(/no matching registry entry/);
    expect(() => compileDesignKnowledge({ roleRegistry: { ...ROLE_REGISTRY, test: { roles: ['invalid' as Role] } } })).toThrow(/unknown registry role/);
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { measureKind: 'centreAngle' }) })).toThrow(/measure\/kind\/unit/);
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { unit: 'm' }) })).toThrow(/measure\/kind\/unit/);
  });

  it('rejects unresolved, foreign, wrong-unit and incompatible computed references', () => {
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, { tiers: { floor: { range: 'missing' } } }) })).toThrow(/not a DS Range/);
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, { tiers: { floor: { max: 'wall.contactM' } } }) })).toThrow(/outside declared standard/);
    expect(() => compileDesignKnowledge({
      templates: replace('near:member>anchor', { tiers: { preferred: { max: 'coffeeTable.armchairMetric.angleDeg' } } }),
    })).toThrow(/must use m/);
    expect(() => compileDesignKnowledge({ templates: replace(tvId, { tiers: { floor: { computed: 'diningTuckBand' } } }) }))
      .toThrow(/invalid computed threshold/);
    expect(() => compileDesignKnowledge({ templates: replace(tvId, { tiers: { floor: { computed: 'tvFloorBand' } } }) }))
      .toThrow(/paired floor and preferred/);
  });

  it('rejects invalid bounds, tier nesting and target ordering', () => {
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, { tiers: { floor: {} } }) })).toThrow(/empty bound/);
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, { tiers: { floor: { min: 1, max: 0 } } }) })).toThrow(/threshold ordering/);
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, { tiers: { floor: { max: NaN } } }) })).toThrow(/threshold ordering/);
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, { tiers: { floor: { max: Infinity } } }) })).toThrow(/nonfinite/);
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, {
      tiers: { floor: { min: 0.3, max: 0.55 }, preferred: { min: 0.2, max: 0.5 } },
    }) })).toThrow(/narrower tier falls outside/);
    expect(() => compileDesignKnowledge({ templates: replace(coffeeId, {
      tiers: { floor: { min: 0.6 }, target: 'coffeeTable.gapM.target' },
    }) })).toThrow(/target: narrower tier falls outside/);
  });

  it('validates applicability and keeps ergonomics, aesthetics and request preferences distinct', () => {
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { applicability: 'exactlyOneBedInScope' }) })).toThrow(/applicability/);
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { intents: [] }) })).toThrow(/seating intents/);
    expect(() => compileDesignKnowledge({ templates: replace(angleId, { tiers: {} }) })).toThrow(/missing rule definition/);
    expect(knowledge.rulesById[tvId]?.tiers.preferred?.category).toBe('ergonomic');
    expect(knowledge.rulesById['againstWall:storage']?.tiers.preferred?.category).toBe('aesthetic');
    expect(knowledge.rulesById['near:moved>reference']?.tiers.preferred?.category).toBe('user_preference');
  });

  it('rejects invalid provenance entries and objective family mappings', () => {
    expect(() => compileDesignKnowledge({ sources: knowledge.sources.slice(1) })).toThrow(/Missing provenance source/);
    expect(() => compileDesignKnowledge({ sources: [...knowledge.sources, knowledge.sources[0]!] })).toThrow(/Duplicate provenance id/);
    expect(() => compileDesignKnowledge({ sources: [{ ...knowledge.sources[0]!, locator: 'other' }, ...knowledge.sources.slice(1)] }))
      .toThrow(/Invalid provenance source/);
    const { [angleId]: _missing, ...familyOf } = OBJECTIVE_CONFIG.familyOf;
    expect(() => compileDesignKnowledge({ objective: { ...OBJECTIVE_CONFIG, familyOf } })).toThrow(/has no objective family/);
  });
});
