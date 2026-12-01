import { REGISTRY } from './registry';
import type { RuleMode, RuleSpec } from './types';

const MODES: readonly string[] = ['off', 'shadow', 'active'];
const isMode = (v: string): v is RuleMode => MODES.includes(v);

export interface DesignRulesEnv { AI_DESIGN_RULES?: string; AI_DESIGN_RULES_OVERRIDES?: string }

/** `AI_DESIGN_RULES`: off | shadow | active. Unset or anything else is `off` (a typo must never switch rules on). */
export function designRulesMode(env: DesignRulesEnv = process.env): RuleMode {
  const v = env.AI_DESIGN_RULES?.trim().toLowerCase();
  return v && isMode(v) ? v : 'off';
}

/** `AI_DESIGN_RULES_OVERRIDES`: "id:mode,id:mode". Tokens that are not `id:off|shadow|active` are ignored; a later token wins. */
export function parseRuleOverrides(raw: string | undefined): Record<string, RuleMode> {
  const out: Record<string, RuleMode> = {};
  for (const token of (raw ?? '').split(',')) {
    const cut = token.lastIndexOf(':');
    if (cut <= 0) continue;
    const id = token.slice(0, cut).trim(), mode = token.slice(cut + 1).trim().toLowerCase();
    if (id && isMode(mode)) out[id] = mode;
  }
  return out;
}

/**
 * The mode of every rule for one run. Global `off` turns everything off (overrides included: with `off` nothing is evaluated).
 * Otherwise a rule runs at its `defaultMode`, capped by the global flag (`shadow` never lets a rule be active), and an override
 * replaces that for the named id (bench/local only; it can raise a rule to `active` under `shadow`, which is the point of an arm).
 */
export function ruleModes(env: DesignRulesEnv = process.env, rules: readonly RuleSpec[] = REGISTRY): Record<string, RuleMode> {
  const global = designRulesMode(env), overrides = parseRuleOverrides(env.AI_DESIGN_RULES_OVERRIDES);
  const out: Record<string, RuleMode> = {};
  for (const rule of rules) {
    if (global === 'off') { out[rule.id] = 'off'; continue; }
    const capped: RuleMode = global === 'shadow' && rule.defaultMode === 'active' ? 'shadow' : rule.defaultMode;
    out[rule.id] = overrides[rule.id] ?? capped;
  }
  return out;
}

/** AI-32 Phase 1: the virtual rule id of the functional quality gate (`functionalQuality.ts`); it is not a registry rule. */
export const QUALITY_FLOOR_RULE_ID = 'quality.floor';

/**
 * AI-32 Phase 1 (design D2 section 5): the mode of the functional quality gate. `ruleModes` semantics for the virtual rule `quality.floor`
 * with default `shadow`: `AI_DESIGN_RULES` off or unset gives `off` (never evaluated, zero cost); shadow or active gives `shadow` (trace
 * only); only `AI_DESIGN_RULES_OVERRIDES=quality.floor:active` makes it `active` (route decisions + the `LAYOUT_QUALITY_FLOOR` warning).
 */
export function qualityGateMode(env: DesignRulesEnv = process.env): RuleMode {
  if (designRulesMode(env) === 'off') return 'off';
  return parseRuleOverrides(env.AI_DESIGN_RULES_OVERRIDES)[QUALITY_FLOOR_RULE_ID] ?? 'shadow';
}
