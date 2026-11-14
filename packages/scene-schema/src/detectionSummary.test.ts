import { describe, expect, it } from 'vitest';
import { DetectionSummaryInputSchema, DetectionSummarySchema, LANE_CLASS_KEYS, LANE_CLASS_LIMITS } from './detectionSummary';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: id(i + 1), size: [0.4, 0.4] as [number, number] }));

describe('detection summary schema', () => {
  it('accepts a full cushion row (class limit 6) and a carrier link', () => {
    const s = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 6, approx: false, items: items(6).map((i, k) => (k === 0 ? { ...i, carrierIndex: 3, local: [0.2, -0.1] } : i)) }] };
    expect(DetectionSummaryInputSchema.safeParse(s).success).toBe(true);
  });
  it('refuses over the class limit, unknown class or key, unknown properties, duplicates, too many items', () => {
    const row = (cls: string, key: string, n: number) => ({ cls, key, count: n, approx: false, items: items(n) });
    expect(DetectionSummaryInputSchema.safeParse({ version: 1, lane: [row('microwave', 'appliances.microwave', 2)] }).success).toBe(false);
    expect(DetectionSummaryInputSchema.safeParse({ version: 1, lane: [row('sofa', 'x', 1)] }).success).toBe(false);
    expect(DetectionSummaryInputSchema.safeParse({ version: 1, lane: [row('cushion', 'decor', 1)] }).success).toBe(false);
    expect(DetectionSummaryInputSchema.safeParse({ version: 1, lane: [{ ...row('cushion', 'textiles.cushion', 1), extra: 1 }] }).success).toBe(false);
    expect(DetectionSummaryInputSchema.safeParse({ version: 1, lane: [row('cushion', 'textiles.cushion', 1), row('cushion', 'textiles.cushion', 1)] }).success).toBe(false);
    const all = ['decoration', 'cushion', 'table_lamp', 'small_appliance', 'microwave', 'hob', 'trash_can', 'box', 'security_camera', 'smoke_detector'];
    const total = all.reduce((n, c) => n + LANE_CLASS_LIMITS[c]!, 0);
    expect(total).toBeLessThanOrEqual(30);
    expect(DetectionSummaryInputSchema.safeParse({ version: 2, lane: [] }).success).toBe(false);
  });
  it('the stored form takes carrierId and not carrierIndex', () => {
    const row = { cls: 'table_lamp', key: LANE_CLASS_KEYS.table_lamp, count: 1, approx: false, items: [{ ...items(1)[0]!, carrierId: 'abc' }] };
    expect(DetectionSummarySchema.safeParse({ version: 1, lane: [row] }).success).toBe(true);
    expect(DetectionSummarySchema.safeParse({ version: 1, lane: [{ ...row, items: [{ ...row.items[0]!, carrierIndex: 1 }] }] }).success).toBe(false);
  });
});
