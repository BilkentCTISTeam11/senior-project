import type { MaterialRef } from '@keyif/scene-schema';
import { materialByKey } from '../materials';

/** The solid colour a zone's finish stands for in the plan (a free colour wins over its library key; a product shows its fallback key colour). */
export const finishColor = (finish: MaterialRef | undefined, fallback = '#9ca3af'): string => (finish ? (finish.colorHex ?? materialByKey(finish.key).color) : fallback);
