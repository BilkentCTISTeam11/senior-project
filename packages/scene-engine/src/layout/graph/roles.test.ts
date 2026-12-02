import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnchorType } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ProductDims } from '../../validation';
import {
  HEURISTIC_SUPPORT_MAX_H,
  HEURISTIC_SUPPORT_MIN_H,
  POPULATIONS,
  POPULATION_SETS,
  ROLE_REGISTRY,
  VALIDATOR_ONLY_SLUGS,
  candidateRoles,
  capabilitiesOf,
  isSeatEntry,
} from './roles';
import type { CapabilityItem, Role } from './types';

const dims = (productId: string, slug: string | undefined, w: number, d: number, h: number, anchorType: AnchorType = 'FLOOR', extra: Partial<ProductDims> = {}): ProductDims =>
  ({ productId, width: w, depth: d, height: h, anchorType, ...(slug === undefined ? {} : { categorySlug: slug }), ...extra });
const item = (productId: string, anchor: AnchorType = 'FLOOR', extra: Partial<CapabilityItem> = {}): CapabilityItem => ({ productId, anchor, ...extra });
const catalogue = (...list: ProductDims[]) => new Map(list.map((p) => [p.productId, p]));
const rolesOf = (d: ProductDims, anchor: AnchorType = d.anchorType) => candidateRoles(capabilitiesOf(item(d.productId, anchor), catalogue(d))!);

describe('ROLE_REGISTRY: intrinsic candidate roles (design 1.2)', () => {
  it('multi-role items list every function they can serve, in preference order', () => {
    expect(ROLE_REGISTRY.koltuk!.roles).toEqual(['viewerSeat', 'conversationSeat', 'readingSeat']);
    expect(ROLE_REGISTRY.berjer!.roles).toEqual(['viewerSeat', 'conversationSeat', 'readingSeat']);
    expect(ROLE_REGISTRY['toplanti-masasi']!.roles).toEqual(['diningSurface', 'workSurface']);
    expect(ROLE_REGISTRY.komodin!.roles).toEqual(['supportSurface', 'storage']);
    expect(ROLE_REGISTRY['tv-unitesi']!.roles).toEqual(['focal', 'storage', 'supportSurface']);
    expect(ROLE_REGISTRY['tv-unitesi']).toMatchObject({ focalKind: 'tv', supportClass: 'unit' });
    expect(ROLE_REGISTRY['makyaj-masasi']!.roles).toEqual(['workSurface', 'storage']);
    expect(ROLE_REGISTRY['misafir-sandalyesi']!.roles).toEqual(['diningSeat', 'workSeat']);
    expect(ROLE_REGISTRY['calisma-koltugu']!.roles).toEqual(['workSeat', 'diningSeat']);
  });

  it('every row is well formed: non-empty roles, unknown <=> outOfScope, sub-classes only with a matching role', () => {
    for (const [slug, e] of Object.entries(ROLE_REGISTRY)) {
      expect(e.roles.length, slug).toBeGreaterThan(0);
      expect(new Set(e.roles).size, slug).toBe(e.roles.length);
      if (e.roles.includes('unknown')) expect(e, slug).toEqual({ roles: ['unknown'], unknown: 'outOfScope' });
      else expect(e.unknown, slug).toBeUndefined();
      if (e.seatClass) expect(isSeatEntry(e), slug).toBe(true);
      if (isSeatEntry(e)) expect(e.seatClass, slug).toBeDefined();
      if (e.supportClass) expect(e.roles, slug).toContain('supportSurface');
      if (e.focalKind) expect(e.roles, slug).toContain('focal');
      if (e.lightingClass) expect(e.roles, slug).toEqual(['lighting']);
      if (e.barStool) expect(e.seatClass, slug).toBe('stool');
      if (e.anchorOf === 'seating') expect(e.seatClass, slug).toBe('sofa');
      if (e.anchorOf === 'dining') expect(e.roles[0], slug).toBe('diningSurface');
      if (e.anchorOf === 'work') expect(e.roles[0], slug).toBe('workSurface');
      if (e.anchorOf === 'sleeping') expect(e.roles, slug).toEqual(['sleepingSurface']);
    }
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(ROLE_REGISTRY)).toBe(true);
    for (const e of Object.values(ROLE_REGISTRY)) expect(Object.isFrozen(e) && Object.isFrozen(e.roles)).toBe(true);
    for (const p of Object.values(POPULATIONS)) expect(Object.isFrozen(p)).toBe(true);
    expect(() => { (ROLE_REGISTRY.koltuk!.roles as Role[]).push('decor'); }).toThrow();
  });

  it('knows the validator-only slugs', () => {
    for (const slug of VALIDATOR_ONLY_SLUGS) expect(ROLE_REGISTRY[slug], slug).toBeDefined();
  });

  it('populations come in both container forms with the same members', () => {
    for (const [name, slugs] of Object.entries(POPULATIONS))
      expect([...POPULATION_SETS[name as keyof typeof POPULATIONS]], name).toEqual([...slugs]);
  });
});

describe('capabilitiesOf (design 1.2)', () => {
  it('reads facts through itemDims: a configured item uses its config size, not the catalogue default', () => {
    const p = dims('wardrobe', 'gardirop', 2.2, 0.62, 2.18);
    const plain = capabilitiesOf(item('wardrobe'), catalogue(p))!;
    expect(plain).toMatchObject({ slug: 'gardirop', registered: true, w: 2.2, d: 0.62, h: 2.18, catalogueAnchor: 'FLOOR', hasFront: true, flat: false });
    expect(plain.area).toBeCloseTo(2.2 * 0.62);
    expect(plain.layoutKinds).toEqual(['wallHugging']);
    expect(plain.useZone).toEqual({ front: 0.7 });
    const configured = capabilitiesOf(item('wardrobe', 'FLOOR', { config: { width: 1.0, depth: 0.5, height: 2.0 } as CapabilityItem['config'] }), catalogue(p))!;
    expect([configured.w, configured.d, configured.h]).toEqual([1.0, 0.5, 2.0]);
  });

  it('undefined for an unknown product', () => {
    expect(capabilitiesOf(item('missing'), catalogue())).toBeUndefined();
  });

  it('derives the validator kind, anchors, support and fixture facts', () => {
    const tv = capabilitiesOf(item('tv', 'SURFACE'), catalogue(dims('tv', 'televizyon', 0.906, 0.298, 0.6, 'SURFACE', { allowedAnchors: ['SURFACE', 'WALL'] })))!;
    expect(tv).toMatchObject({ placedAnchor: 'SURFACE', catalogueAnchor: 'SURFACE', needsSupport: true, anchors: ['SURFACE', 'WALL'], validatorKind: 'solid', hasFront: true });
    expect(tv.layoutKinds).toEqual([]); // televizyon is a focal KIND only on the floor; its focal ROLE is the registry's
    const rug = capabilitiesOf(item('rug'), catalogue(dims('rug', 'hali', 2, 3, 0.01)))!;
    expect(rug).toMatchObject({ flat: true, validatorKind: 'rug', hasFront: false, anchors: ['FLOOR'] });
    const pendant = capabilitiesOf(item('p', 'CEILING'), catalogue(dims('p', 'avize-sarkit', 0.5, 0.5, 0.8, 'CEILING', { fixtureType: 'PENDANT' })))!;
    expect(pendant.fixture).toBe(true);
    const none = capabilitiesOf(item('n', 'CEILING'), catalogue(dims('n', 'plafonyer', 0.5, 0.5, 0.1, 'CEILING', { fixtureType: 'NONE' })))!;
    expect(none.fixture).toBe(false);
    const sofa = capabilitiesOf(item('s'), catalogue(dims('s', 'kanepe', 2, 0.95, 0.85, 'FLOOR', { softHostGuests: ['yastik'], carriesItems: false })))!;
    expect(sofa).toMatchObject({ softHost: true, carries: false, hasFront: true, validatorKind: 'solid' });
    const chair = capabilitiesOf(item('c'), catalogue(dims('c', 'sandalye', 0.45, 0.5, 0.85)))!;
    expect(chair.validatorKind).toBe('chair');
    const coffee = capabilitiesOf(item('k'), catalogue(dims('k', 'sehpa', 1, 0.5, 0.45, 'FLOOR', { carriesItems: true })))!;
    expect(coffee).toMatchObject({ validatorKind: 'table', carries: true, hasFront: false });
  });

  it('never reads the display name', () => {
    const a = capabilitiesOf(item('x'), catalogue(dims('x', 'koltuk', 0.8, 0.8, 0.9, 'FLOOR', { name: 'Kanepe Lambader TV' })));
    const b = capabilitiesOf(item('x'), catalogue(dims('x', 'koltuk', 0.8, 0.8, 0.9)));
    expect(a).toEqual(b);
  });
});

describe('candidateRoles', () => {
  it('registered slug: registry candidates with confidence registry and the row as entry', () => {
    const r = rolesOf(dims('a', 'berjer', 0.86, 0.98, 1.0));
    expect(r).toEqual({ roles: ['viewerSeat', 'conversationSeat', 'readingSeat'], confidence: 'registry', entry: ROLE_REGISTRY.berjer });
    r.roles.push('decor'); // a copy: callers cannot mutate the registry
    expect(ROLE_REGISTRY.berjer!.roles).toHaveLength(3);
  });

  it('listed out-of-scope slug: unknown/outOfScope with registry confidence, even when a heuristic would match', () => {
    expect(rolesOf(dims('c', 'cocuk-mobilyasi', 1, 0.5, 0.6, 'FLOOR', { carriesItems: true }))).toMatchObject({ roles: ['unknown'], confidence: 'registry', unknown: 'outOfScope' });
    expect(rolesOf(dims('f', 'buzdolabi', 0.7, 0.65, 1.9))).toMatchObject({ roles: ['unknown'], unknown: 'outOfScope' });
  });

  it('unregistered slug with no matching heuristic: unknown/unclassified, never throws', () => {
    expect(rolesOf(dims('u', 'bilinmeyen-urun', 0.5, 0.9, 0.6))).toEqual({ roles: ['unknown'], confidence: 'heuristic', unknown: 'unclassified' });
    expect(rolesOf(dims('v', undefined, 0.5, 0.9, 0.6))).toEqual({ roles: ['unknown'], confidence: 'heuristic', unknown: 'unclassified' });
    expect(capabilitiesOf(item('v'), catalogue(dims('v', undefined, 0.5, 0.9, 0.6)))!.slug).toBe('');
  });

  it('heuristics, first match wins (design 1.3)', () => {
    const h = (d: ProductDims, anchor?: AnchorType) => { const r = rolesOf(d, anchor); expect(r.confidence).toBe('heuristic'); expect(r.entry).toBeUndefined(); return r.roles; };
    expect(h(dims('1', 'yeni-kilim', 1.6, 2.3, 0.01))).toEqual(['floorCovering']); // thin floor item = validator rug
    expect(h(dims('2', 'yeni-obje', 0.2, 0.2, 0.3, 'SURFACE'))).toEqual(['decor']);
    expect(h(dims('3', 'yeni-avize', 0.5, 0.5, 0.6, 'CEILING', { fixtureType: 'CHANDELIER' }))).toEqual(['lighting']);
    expect(h(dims('3w', 'yeni-aplik', 0.2, 0.1, 0.3, 'WALL', { fixtureType: 'SPOT' }))).toEqual(['lighting']);
    expect(h(dims('3n', 'yeni-raf', 0.8, 0.25, 0.3, 'WALL', { fixtureType: 'NONE' }))).toEqual(['unknown']);
    expect(h(dims('4', 'yeni-dolap', 0.9, 0.45, 1.8))).toEqual(['storage']); // tall + shallow = wallHugging
    expect(h(dims('5', 'yeni-sehpa', 0.6, 0.6, 0.5, 'FLOOR', { carriesItems: true }))).toEqual(['supportSurface']);
    expect(h(dims('5lo', 'yeni-sehpa', 0.6, 0.6, HEURISTIC_SUPPORT_MIN_H - 0.01, 'FLOOR', { carriesItems: true }))).toEqual(['unknown']);
    expect(h(dims('5hi', 'yeni-sehpa', 0.6, 0.9, HEURISTIC_SUPPORT_MAX_H + 0.01, 'FLOOR', { carriesItems: true }))).toEqual(['unknown']);
    expect(h(dims('5nc', 'yeni-sehpa', 0.6, 0.6, 0.5))).toEqual(['unknown']); // no carriesItems
    // Order: a thin SURFACE-catalogued item placed on the floor is a rug (rule 1) before decor (rule 2).
    expect(h(dims('6', 'yeni-paspas', 0.5, 0.8, 0.01, 'SURFACE'), 'FLOOR')).toEqual(['floorCovering']);
    // A tall, shallow item that also carries items: storage (rule 4) before supportSurface (rule 5).
    expect(h(dims('7', 'yeni-etajer', 0.8, 0.4, 1.05, 'FLOOR', { carriesItems: true }))).toEqual(['storage']);
  });

  it('a heuristic never produces a seat, focal, dining or sleeping surface (an unknown item cannot create a floor violation)', () => {
    const forbidden: Role[] = ['viewerSeat', 'diningSeat', 'workSeat', 'conversationSeat', 'readingSeat', 'focal', 'diningSurface', 'sleepingSurface', 'workSurface'];
    const anchors: AnchorType[] = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'];
    for (const anchor of anchors)
      for (const h of [0.01, 0.4, 0.8, 1.2, 2.0])
        for (const d of [0.3, 0.9])
          for (const carriesItems of [true, false])
            for (const fixtureType of [undefined, 'PENDANT']) {
              const r = rolesOf(dims('z', 'bilinmeyen-urun', 1, d, h, anchor, { carriesItems, ...(fixtureType ? { fixtureType } : {}) }));
              expect(r.roles.filter((x) => forbidden.includes(x))).toEqual([]);
              expect(r.roles.length).toBe(1);
            }
  });
});

describe('roles.ts import rule (design 1.6, risk 3)', () => {
  const source = readFileSync(join(__dirname, 'roles.ts'), 'utf8');
  it('imports only kinds, validation, itemDims, designStandards (types), ./types and ./registry', () => {
    const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const dynamic = [...source.matchAll(/\b(?:import|require)\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(dynamic).toEqual([]);
    expect(specifiers.length).toBeGreaterThan(0);
    const allowed = new Set(['../kinds', '../../validation', '../../itemDims', '../designStandards', './types', './registry']);
    expect(specifiers.filter((s) => !allowed.has(s!))).toEqual([]);
    const ds = [...source.matchAll(/^\s*import\s+(type\s+)?[^'"]*from\s+['"]\.\.\/designStandards['"]/gm)];
    for (const m of ds) expect(m[1], 'designStandards may be imported for types only').toBeDefined();
  });
  it('has no product-keyed lookup and no env read', () => {
    expect(source).not.toMatch(/\.get\([^()]*\bproductId\b/);
    expect(source).not.toMatch(/\[[^\]]*\bproductId\b[^\]]*\]/);
    expect(source).not.toMatch(/process\.env|import\.meta\.env/);
  });
});

/**
 * AI-33 Phase 3 B2: the legacy layout modules read POPULATIONS / POPULATION_SETS from ./registry. A runtime import cycle through the registry
 * would make a module-level `const X = POPULATION_SETS.y` evaluation-order dependent (TDZ), so the registry must stay a leaf and nothing the
 * registry (or roles.ts) loads at runtime may import it back. Type-only imports are erased and do not count.
 */
describe('registry import scan (B2: no runtime cycle through the role registry)', () => {
  const SRC = join(__dirname, '../..');
  const runtimeImports = (file: string): string[] => {
    const text = readFileSync(file, 'utf8');
    const out: string[] = [];
    for (const m of text.matchAll(/^\s*(?:import|export)\s+([^'"]*?)\s*from\s+['"]([^'"]+)['"]/gm)) {
      const [, clause, spec] = m as unknown as [string, string, string];
      if (!spec.startsWith('.') || /^type\b/.test(clause)) continue;
      const named = clause.match(/^\{([\s\S]*)\}$/);
      if (named && named[1]!.split(',').map((x) => x.trim()).filter(Boolean).every((x) => x.startsWith('type '))) continue;
      out.push(spec);
    }
    for (const m of text.matchAll(/^\s*import\s+['"](\.[^'"]+)['"]/gm)) out.push(m[1]!);
    return out.map((spec) => {
      const base = join(file, '..', spec);
      return [`${base}.ts`, join(base, 'index.ts')].find((c) => existsSync(c)) ?? `${base}.ts`;
    });
  };
  const closure = (start: string): Set<string> => {
    const seen = new Set<string>();
    const todo = [start];
    while (todo.length) {
      const f = todo.pop()!;
      if (seen.has(f) || !existsSync(f)) continue;
      seen.add(f);
      todo.push(...runtimeImports(f));
    }
    return seen;
  };
  const registry = join(__dirname, 'registry.ts');
  const roles = join(__dirname, 'roles.ts');
  /** Every source module (not tests) that imports the registry or roles.ts at runtime. */
  const importers = (target: string): string[] => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, name.name);
        if (name.isDirectory()) walk(p);
        else if (p.endsWith('.ts') && !/\.(test|spec|fixture)\.ts$/.test(p) && p !== target && runtimeImports(p).includes(target)) files.push(p);
      }
    };
    walk(SRC);
    return files;
  };

  it('registry.ts is a leaf: it imports only types from ./types', () => {
    const source = readFileSync(registry, 'utf8');
    const specifiers = [...source.matchAll(/^\s*(?:import|export)\b([^'"]*?)from\s+['"]([^'"]+)['"]/gm)];
    expect(specifiers.map((m) => m[2])).toEqual(['./types']);
    expect(specifiers.every((m) => /^\s*type\b/.test(m[1]!))).toBe(true);
    expect(source).not.toMatch(/\b(?:import|require)\(/);
    expect([...closure(registry)]).toEqual([registry]);
  });

  it('the re-pointed legacy modules import the registry leaf', () => {
    const users = importers(registry).map((f) => f.slice(SRC.length + 1)).sort();
    for (const f of ['layout/groups.ts', 'layout/effective.ts', 'layout/seatingArchetypes.ts', 'layout/orphanCoffee.ts', 'layout/accentPlacement.ts',
      'layout/rules/tv.ts', 'layout/rules/rugCoversSeats.ts', 'layout/rules/allSeatsView.ts', 'layout/rules/zones.ts', 'layout/rules/evaluate.ts'])
      expect(users, f).toContain(f);
  });

  it('no module that roles.ts loads at runtime imports roles.ts back (roles.ts is not a legacy import target)', () => {
    const loaded = closure(roles);
    expect(importers(roles).filter((f) => loaded.has(f))).toEqual([]);
  });
});
