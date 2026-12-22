/**
 * OC-30 integration: every prompt version a deployment can name is known to every list and function that handles versions, and
 * each has exactly the rules it was made with. A version added to one place only fails here.
 */
import { describe, expect, it } from 'vitest';
import { AppConfigService } from '../config/app-config.service';
import { envSchema, validateEnv } from '../config/env.schema';
import {
  DETAILED_PROMPT_VERSION_DEFAULT, DETAILED_PROMPT_VERSION_SETTINGS, DETAILED_PROMPT_VERSIONS_NEEDING_F3, DETAILED_PROMPT_VERSIONS_NEEDING_F4, DETAILED_PROMPT_VERSIONS_PRUNING, detailedPromptVersionOf,
  FINISH_VERSION_SETTINGS, finishVersionOf,
} from '../config/photo-model-versions';
import { closedReview } from './agent-loop';
import {
  detailedPromptOrder, PHOTO_MODEL_CLOSED_REVIEW_VERSIONS, PHOTO_MODEL_DETAILED_PROMPT_VERSIONS, PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS, PHOTO_MODEL_PERCEPTION_VERSIONS, PHOTO_MODEL_PHOTO_VIEW_VERSIONS, PHOTO_MODEL_PROMPT_VERSION_DETAILED, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4F, PHOTO_MODEL_RUN_CONTROL_VERSIONS,
  PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5A, promptVersionAtLeast, selectsMaterials,
} from './runner-rules';
import { FINISH_VERSIONS, finishFromF2, finishFromF3, laterFinishOf } from './swatch-tile';

const settings = envSchema.shape.PHOTO_MODEL_DETAILED_PROMPT_VERSION.unwrap().options;
const prunes = (version: string): boolean => (DETAILED_PROMPT_VERSIONS_PRUNING as readonly string[]).includes(version);
const config = (values: Record<string, unknown>) =>
  new AppConfigService({ get: (name: string) => ({ PHOTO_MODEL_MAX_ROUNDS: 6, PHOTO_MODEL_PRODUCT_BUDGET_USD: 6, ...values })[name] } as never).photoModel;

/** What each version has beyond the ones every version from `sc-4c` on has: sc-4f's run control, V1, the library's materials, the closed questions. */
const RULES: Record<string, { sc4f: boolean; v1: boolean; materials: boolean; closed: boolean; masks?: true; control?: true; views?: true }> = {
  'sc-4c': { sc4f: false, v1: false, materials: false, closed: false },
  'sc-4d': { sc4f: false, v1: false, materials: false, closed: false },
  'sc-4e': { sc4f: false, v1: false, materials: false, closed: false },
  'sc-4f': { sc4f: true, v1: false, materials: false, closed: false },
  'sc-4h': { sc4f: true, v1: false, materials: true, closed: false },
  'sc-5a': { sc4f: true, v1: true, materials: false, closed: false },
  'sc-5b': { sc4f: true, v1: true, materials: false, closed: true },
  'sc-5e': { sc4f: true, v1: true, materials: true, closed: false },
  'sc-5f': { sc4f: true, v1: true, materials: true, closed: false, masks: true },
  'sc-5g': { sc4f: true, v1: true, materials: true, closed: false, masks: true, control: true },
  'sc-5h': { sc4f: true, v1: true, materials: true, closed: false, masks: true, control: true, views: true },
};

describe('OC-30 integration: every configurable prompt version is known everywhere', () => {
  it.each([...settings])('%s: the env schema, the config, the enrolment list, the order and the rules agree', (version) => {
    expect(detailedPromptOrder(version)).not.toBeNull();
    if (prunes(version)) {
      expect(config({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: version }).detailedPromptVersion).toBe(DETAILED_PROMPT_VERSION_DEFAULT);
      expect(PHOTO_MODEL_DETAILED_PROMPT_VERSIONS).not.toContain(version);
      return;
    }
    expect(config({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: version }).detailedPromptVersion).toBe(version);
    expect(PHOTO_MODEL_DETAILED_PROMPT_VERSIONS).toContain(version);
    expect({
      sc4f: promptVersionAtLeast(version, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4F), v1: promptVersionAtLeast(version, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5A),
      materials: selectsMaterials(version, 'f4'), closed: closedReview({ promptVersion: version }, {}), ...(PHOTO_MODEL_PERCEPTION_VERSIONS.includes(version) ? { masks: true } : {}), ...(PHOTO_MODEL_RUN_CONTROL_VERSIONS.includes(version) ? { control: true } : {}), ...(PHOTO_MODEL_PHOTO_VIEW_VERSIONS.includes(version) ? { views: true } : {}),
    }).toEqual(RULES[version]);
    expect(selectsMaterials(version, 'f3')).toBe(false);
    // The finish each needs, from the schema itself.
    const base = {
      DATABASE_URL: 'postgresql://x:x@localhost:5432/x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'x', S3_ACCESS_KEY_ID: 'x', S3_SECRET_ACCESS_KEY: 'x',
      ASSET_PUBLIC_URL: 'http://localhost:9000/x', NODE_ENV: 'development', PHOTO_MODEL_DETAILED_ENABLED: 'true', PHOTO_MODEL_DETAILED_PROMPT_VERSION: version,
    };
    const starts = (env: Record<string, string>) => { try { validateEnv({ ...base, ...env }); return true; } catch { return false; } };
    const prod = { NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32) };
    const materials = RULES[version]!.materials;
    expect(FINISH_VERSION_SETTINGS.map((finish) => starts({ PHOTO_MODEL_FINISH_VERSION: finish }))).toEqual(materials ? [false, false, false, true] : [true, true, true, true]);
    expect(FINISH_VERSION_SETTINGS.map((finish) => starts({ ...prod, PHOTO_MODEL_FINISH_VERSION: finish })))
      // OC-36: sc-5g is released; sc-5b and sc-5f are not.
      .toEqual((RULES[version]!.masks && !RULES[version]!.control) || RULES[version]!.closed ? [false, false, false, false] : materials ? [false, false, false, true] : RULES[version]!.sc4f ? [false, false, true, true] : [false, true, true, true]);
  });

  it('the lists hold the same versions, in the order of the versions, and name no other', () => {
    expect(settings).toEqual([...DETAILED_PROMPT_VERSION_SETTINGS]);
    expect([...PHOTO_MODEL_DETAILED_PROMPT_VERSIONS]).toEqual(settings.filter((version) => !prunes(version)));
    const orders = settings.map((version) => detailedPromptOrder(version)!);
    expect(orders).toEqual([...new Set(orders)].sort((a, b) => a - b));
    expect(PHOTO_MODEL_PROMPT_VERSION_DETAILED).toBe(DETAILED_PROMPT_VERSION_DEFAULT);
    expect(Object.keys(RULES)).toEqual([...PHOTO_MODEL_DETAILED_PROMPT_VERSIONS]);
    expect([...DETAILED_PROMPT_VERSIONS_NEEDING_F4]).toEqual([...PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS]);
    for (const list of [DETAILED_PROMPT_VERSIONS_NEEDING_F3, DETAILED_PROMPT_VERSIONS_PRUNING, PHOTO_MODEL_CLOSED_REVIEW_VERSIONS, PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS, PHOTO_MODEL_PERCEPTION_VERSIONS, PHOTO_MODEL_RUN_CONTROL_VERSIONS, PHOTO_MODEL_PHOTO_VIEW_VERSIONS]) for (const version of list) expect(settings).toContain(version);
  });

  it('the mask service needs its key; without one there is no service', () => {
    const base = {
      DATABASE_URL: 'postgresql://x:x@localhost:5432/x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'x', S3_ACCESS_KEY_ID: 'x', S3_SECRET_ACCESS_KEY: 'x',
      ASSET_PUBLIC_URL: 'http://localhost:9000/x', NODE_ENV: 'development',
    };
    const perception = (env: Record<string, string | undefined>) => { const values = validateEnv({ ...base, ...env }) as unknown as Record<string, unknown>; return new AppConfigService({ get: (name: string) => values[name] } as never).perception; };
    expect(perception({})).toBeNull();
    expect(perception({ PERCEPTION_URL: '', PERCEPTION_KEY: '' })).toBeNull();
    expect(perception({ PERCEPTION_URL: 'http://gpu-perception:8000', PERCEPTION_KEY: 'k'.repeat(24) })).toEqual({ url: 'http://gpu-perception:8000', key: 'k'.repeat(24) });
    for (const env of [{ PERCEPTION_URL: 'http://gpu-perception:8000' }, { PERCEPTION_URL: 'file:///x', PERCEPTION_KEY: 'k'.repeat(24) }, { PERCEPTION_URL: 'http://x', PERCEPTION_KEY: 'short' }]) expect(() => perception(env)).toThrow(/PERCEPTION_/);
  });

  it('a version this build does not know fails, by name, in the schema and in the config; it never becomes the default', () => {
    for (const version of ['sc-5c', 'sc-5d', 'sc-4g', 'sc-5', 'sc-6a', '', null, 'SC-5E']) {
      expect(envSchema.shape.PHOTO_MODEL_DETAILED_PROMPT_VERSION.safeParse(version).success).toBe(false);
      expect(() => config({ PHOTO_MODEL_DETAILED_PROMPT_VERSION: version })).toThrow(/PHOTO_MODEL_DETAILED_PROMPT_VERSION: this build does not know the version/);
      expect(() => detailedPromptVersionOf(version)).toThrow();
    }
    expect(() => config({ PHOTO_MODEL_FINISH_VERSION: 'f5' })).toThrow(/PHOTO_MODEL_FINISH_VERSION: this build does not know the version "f5"/);
    expect(config({})).toMatchObject({ detailedPromptVersion: DETAILED_PROMPT_VERSION_DEFAULT, finishVersion: 'f1' });
  });

  it('every finish version is read as itself, by the config and by a stored round, and keeps the rules of those before it', () => {
    expect([...FINISH_VERSIONS]).toEqual([...FINISH_VERSION_SETTINGS]);
    expect(FINISH_VERSIONS.filter((finish) => !finishFromF2(finish))).toEqual(['f1']);
    expect(FINISH_VERSIONS.filter((finish) => !finishFromF3(finish))).toEqual(['f1', 'f2']);
    for (const finish of FINISH_VERSION_SETTINGS) {
      expect(finishVersionOf(finish)).toBe(finish);
      expect(laterFinishOf(finish) ?? 'f1').toBe(finish);
    }
  });
});
