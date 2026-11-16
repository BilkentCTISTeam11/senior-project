import { ModularSystemRevPayloadSchema, type ModularSystemRevPayload } from '@keyif/scene-schema';
import { type Prisma } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';

/**
 * MOD-8 §6.10: the one public reading of "the revision a shopper sees". Only an ACTIVE system is public, and an ACTIVE system
 * has published its current revision (`published_rev = current_rev`, check `modular_systems_published_rev_state`), so the
 * public payload is always `currentRevision`. Shared by the configurator read (`publicView`) and the catalogue series card,
 * so the two can never show different modules or finishes.
 */
export const ACTIVE_SYSTEM_WHERE = { status: 'ACTIVE' } as const satisfies Prisma.ModularSystemWhereInput;

/** The current revision payload of a system row (only meaningful together with `ACTIVE_SYSTEM_WHERE`). */
export const CURRENT_REVISION_SELECT = { currentRevision: { select: { payload: true } } } as const satisfies Prisma.ModularSystemSelect;

/** A stored payload parsed, or null when it no longer parses (never expected: revisions are validated on insert). */
export function parseRevisionPayload(payload: unknown): ModularSystemRevPayload | null {
  const parsed = ModularSystemRevPayloadSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/**
 * The parsed current revision payload of each ACTIVE system among `systemIds`, in ONE query for the whole set (MOD-8: one per
 * catalogue page, never one per card). A DRAFT or HIDDEN system, an unknown id or a payload that no longer parses is absent.
 * Flag-agnostic: the caller decides whether MODULAR_ENABLED allows the read at all.
 */
export async function activeRevisionPayloads(
  db: Pick<PrismaService, 'modularSystem'>,
  systemIds: readonly string[],
): Promise<Map<string, ModularSystemRevPayload>> {
  const out = new Map<string, ModularSystemRevPayload>();
  if (systemIds.length === 0) return out;
  const rows = await db.modularSystem.findMany({
    where: { id: { in: [...new Set(systemIds)] }, ...ACTIVE_SYSTEM_WHERE },
    select: { id: true, ...CURRENT_REVISION_SELECT },
  });
  for (const row of rows) {
    const payload = row.currentRevision ? parseRevisionPayload(row.currentRevision.payload) : null;
    if (payload) out.set(row.id, payload);
  }
  return out;
}
