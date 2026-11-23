import { describe, expect, it } from 'vitest';
import { designRulesMode, parseRuleOverrides, ruleModes } from './modes';
import type { RuleSpec } from './types';

const rule = (id: string, defaultMode: RuleSpec['defaultMode']): RuleSpec => ({ id, rooms: ['ANY'], needs: [], measure: () => null, cost: () => 0, weight: 1, defaultMode, source: 't' });

describe('AI_DESIGN_RULES', () => {
  it('parses off|shadow|active, case and space tolerant; unset or invalid is off', () => {
    expect(designRulesMode({ AI_DESIGN_RULES: 'shadow' })).toBe('shadow');
    expect(designRulesMode({ AI_DESIGN_RULES: ' Active ' })).toBe('active');
    expect(designRulesMode({ AI_DESIGN_RULES: 'off' })).toBe('off');
    expect(designRulesMode({})).toBe('off');
    expect(designRulesMode({ AI_DESIGN_RULES: 'on' })).toBe('off');
    expect(designRulesMode({ AI_DESIGN_RULES: '' })).toBe('off');
  });
});

describe('AI_DESIGN_RULES_OVERRIDES', () => {
  it('parses "id:mode,id:mode"', () => {
    expect(parseRuleOverrides('dining.servingPath:active,tv.centreHeight:off')).toEqual({ 'dining.servingPath': 'active', 'tv.centreHeight': 'off' });
  });
  it('ignores invalid tokens and keeps the valid ones', () => {
    expect(parseRuleOverrides('a.b:loud,:shadow,nocolon,c.d:shadow,,e.f:')).toEqual({ 'c.d': 'shadow' });
    expect(parseRuleOverrides(undefined)).toEqual({});
    expect(parseRuleOverrides('')).toEqual({});
  });
  it('trims, lowercases the mode, and the last token wins', () => {
    expect(parseRuleOverrides(' a.b : ACTIVE , a.b:off ')).toEqual({ 'a.b': 'off' });
  });
});

describe('ruleModes', () => {
  const rules = [rule('r.active', 'active'), rule('r.shadow', 'shadow'), rule('r.off', 'off')];
  it('global off turns every rule off, overrides included', () => {
    expect(ruleModes({ AI_DESIGN_RULES_OVERRIDES: 'r.active:active' }, rules)).toEqual({ 'r.active': 'off', 'r.shadow': 'off', 'r.off': 'off' });
  });
  it('global shadow caps active rules at shadow; defaultMode off stays off', () => {
    expect(ruleModes({ AI_DESIGN_RULES: 'shadow' }, rules)).toEqual({ 'r.active': 'shadow', 'r.shadow': 'shadow', 'r.off': 'off' });
  });
  it('global active keeps each defaultMode', () => {
    expect(ruleModes({ AI_DESIGN_RULES: 'active' }, rules)).toEqual({ 'r.active': 'active', 'r.shadow': 'shadow', 'r.off': 'off' });
  });
  it('an override replaces the mode of that id only', () => {
    expect(ruleModes({ AI_DESIGN_RULES: 'shadow', AI_DESIGN_RULES_OVERRIDES: 'r.shadow:active,r.active:off,unknown:active' }, rules))
      .toEqual({ 'r.active': 'off', 'r.shadow': 'active', 'r.off': 'off' });
  });
});
