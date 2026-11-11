import { describe, expect, it } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { relationsPrefix, relationsPrefixFor } from './stages/relations';
import { planSeatingGroup, resolveIntent, seatingGeneratorEnabled, seatingGroupsEnabled } from './seating-group';

describe('AI-29 seating group flag and helpers', () => {
  it('is off by default and only on for 1/true/on', () => {
    expect(seatingGroupsEnabled({})).toBe(false);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: '0' })).toBe(false);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: '1' })).toBe(true);
    expect(seatingGeneratorEnabled({})).toBe(true);
    expect(seatingGeneratorEnabled({ AI_SEATING_GENERATOR: '0' })).toBe(false);
  });

  it('auto means tv when a TV unit exists, else conversation; explicit intents win', () => {
    expect(resolveIntent('auto', ['kanepe', 'tv-unitesi'])).toBe('tv');
    expect(resolveIntent('auto', ['kanepe', 'sehpa'])).toBe('conversation');
    expect(resolveIntent('conversation', ['tv-unitesi'])).toBe('conversation');
    expect(resolveIntent('tv', [])).toBe('tv');
  });

  it('keeps the flag-off relations prefix and replaces only the seating line per intent', () => {
    expect(relationsPrefixFor()).toBe(relationsPrefix);
    expect(relationsPrefix).toContain('Seating and the TV unit always face each other');
    for (const intent of ['tv', 'conversation'] as const) {
      const prefix = relationsPrefixFor(intent);
      expect(prefix).not.toContain('Seating and the TV unit always face each other');
      expect(prefix).toContain('already placed by the server');
      expect(prefix.split('\n').length).toBe(relationsPrefix.split('\n').length);
    }
  });

  it('records an explicit fallback reason and never throws for an empty scene or a disabled generator', () => {
    const base = { room: {} as never, working: { ...emptyScene('00000000-0000-4000-8000-000000000001') }, products: new Map(), fixtures: new Map(), requests: [], requested: 'auto' as const };
    expect(planSeatingGroup({ ...base, rearrangeOnly: true, generator: false }).record.outcome).toBe('GENERATOR_OFF');
    const pins = planSeatingGroup({ ...base, rearrangeOnly: false, generator: true });
    expect(pins.record).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'NOT_REARRANGE_ONLY' });
    expect(pins.committed).toBeUndefined();
  });
});
