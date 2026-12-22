import { allSeatsViewRule } from './allSeatsView';
import { orphanCoffeeRule } from './orphanCoffee';
import { rugCoversSeatsRule } from './rugCoversSeats';
import { servingPathRule } from './servingPath';
import { TV_RULES } from './tv';
import { tableClearanceRule } from './tableClearance';
import type { RuleSpec } from './types';

/**
 * AI-31: the production rules, in evaluation (and report) order. Adding one is an append
 * here plus its file. Order is part of the contract: reports and the bench diff read results in this order.
 */
export const REGISTRY: readonly RuleSpec[] = [servingPathRule, ...TV_RULES, rugCoversSeatsRule, orphanCoffeeRule, tableClearanceRule, allSeatsViewRule];

/**
 * The cost terms the generators already compute (seatingArchetypes.ts, diningArchetypes.ts headers), named with dot ids so ratings and
 * reports can refer to them. The terms are NOT migrated into the registry in AI-31; this is a name table only.
 */
export const LEGACY_RULE_IDS: Readonly<Record<string, string>> = {
  // seatingArchetypes.ts (also the bedroom/shared terms it adds)
  'seating.facing': 'facing',
  'seating.deadFloor': 'deadFloor',
  'seating.tvDistance': 'tvDistance',
  'seating.tvAngle': 'tvAngle',
  'seating.tvGap': 'tvGap',
  'seating.coffee': 'coffee',
  'seating.axis': 'axis',
  'seating.balance': 'balance',
  'seating.centring': 'centring',
  'seating.rug': 'rug',
  'seating.rugRule': 'rugRule',
  'seating.placement': 'placement',
  'seating.focalWall': 'focalWall',
  'seating.formation': 'formation',
  'seating.doorBack': 'doorBack',
  'seating.window': 'window',
  'seating.windowBlock': 'windowBlock',
  'seating.path': 'path',
  'seating.seatView': 'seatView',
  // diningArchetypes.ts
  'dining.symmetry': 'symmetry',
  'dining.endChairs': 'endChairs',
  'dining.crowd': 'crowd',
  'dining.facing': 'facing',
  'dining.pullout': 'pullout',
  'dining.centring': 'centring',
  'dining.axis': 'axis',
  'dining.rug': 'rug',
  'dining.windowBlock': 'windowBlock',
  'dining.doorSwing': 'doorSwing',
  'dining.path': 'path',
  'dining.clearance': 'clearance',
};
