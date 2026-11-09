import { z } from 'zod';

/** Moved out of `seed-import.ts` unchanged (CV2-16d1) so the inspector-side opening loader can use it without the embedded seed data. */
/** Height map as `computeHeightMap` produces it: `n x n` cells, both bounds null (empty) or both numbers. */
export const HeightMapSchema = z
  .strictObject({
    n: z.number().int().min(1).max(64),
    min: z.array(z.number().finite().nullable()),
    max: z.array(z.number().finite().nullable()),
  })
  .superRefine((map, ctx) => {
    const cells = map.n * map.n;
    const bad = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (map.min.length !== cells || map.max.length !== cells) return bad('height_map_shape');
    for (let i = 0; i < cells; i++) {
      const lo = map.min[i];
      const hi = map.max[i];
      if ((lo === null) !== (hi === null)) return bad('height_map_cell');
      if (lo !== null && hi !== null && lo! > hi!) return bad('height_map_cell');
    }
  });
export type HeightMapValue = z.infer<typeof HeightMapSchema>;
