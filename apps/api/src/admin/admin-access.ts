import { ForbiddenException, SetMetadata } from '@nestjs/common';
import { AdminRole } from '../generated/prisma/client';
import { ADMIN_AREAS, type AdminArea } from './admin-areas';

/**
 * A14 Admin rolleri: which part of the console each role works in. Roles are fixed in code (no "Rol ekle"): a
 * role is a promise about what someone can change, and every controller declares its area below.
 * - SUPER_ADMIN: everything, including the admin team itself;
 * - ANALYST: reads every area, changes nothing;
 * - the others: their areas, read and write. The audit log is readable by every role.
 */
export { ADMIN_AREAS, type AdminArea } from './admin-areas';

export const ROLE_AREAS: Record<AdminRole, readonly AdminArea[]> = {
  [AdminRole.SUPER_ADMIN]: ADMIN_AREAS,
  [AdminRole.MODERATOR]: ['moderation', 'catalog', 'users', 'audit'],
  [AdminRole.VENDOR_OPS]: ['vendors', 'catalog', 'audit'],
  [AdminRole.CONTENT_EDITOR]: ['content', 'audit'],
  [AdminRole.ANALYST]: ADMIN_AREAS,
};

/** Roles that only read; any other method is refused whatever the area. */
export const READ_ONLY_ROLES: readonly AdminRole[] = [AdminRole.ANALYST];

export const ADMIN_AREA_KEY = 'keyif:admin-area';

/**
 * The console area(s) a controller or handler belongs to; an admin needs one of them. A route marked
 * `@Roles(ADMIN)` without an area is reserved to SUPER_ADMIN, so a forgotten annotation fails closed.
 */
export const AdminAreas = (...areas: AdminArea[]): MethodDecorator & ClassDecorator => SetMetadata(ADMIN_AREA_KEY, areas);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const NOT_ON_PHONE_KEY = 'keyif:admin-not-on-phone';

/**
 * M1 (docs/architecture/mobile-admin-vendor-access.md O1): a route that is never served to an admin on the phone (`app`
 * surface), whatever its areas say. Used where an allowed area would otherwise reach something MD1 keeps on the computer:
 * the costs pages (`settings` or `catalog`) and the CSV exports.
 */
export const NotOnPhone = (): MethodDecorator & ClassDecorator => SetMetadata(NOT_ON_PHONE_KEY, true);

/**
 * Where the admin is working. `phoneAreas` is set only on the phone (`app` surface): the areas allowed there. On the phone
 * the role keeps only those of its areas, the SUPER_ADMIN shortcut does not apply, and routes without an area (reserved to
 * SUPER_ADMIN) are refused.
 */
export interface AdminContext {
  phoneAreas?: readonly AdminArea[];
}

/** The areas the role covers in this context (what `GET /admin/me` reports, so the phone and the console hide the rest). */
export function effectiveAreas(role: AdminRole, ctx: AdminContext = {}): readonly AdminArea[] {
  const own = ROLE_AREAS[role];
  if (!ctx.phoneAreas) return own;
  const phone = ctx.phoneAreas;
  return ADMIN_AREAS.filter((a) => own.includes(a) && phone.includes(a));
}

export function adminMay(role: AdminRole, areas: readonly AdminArea[] | undefined, method: string, ctx: AdminContext = {}): boolean {
  const onPhone = ctx.phoneAreas !== undefined;
  if (role === AdminRole.SUPER_ADMIN && !onPhone) return true;
  if (READ_ONLY_ROLES.includes(role) && !SAFE_METHODS.has(method.toUpperCase())) return false;
  if (!areas || areas.length === 0) return false;
  const covered = effectiveAreas(role, ctx);
  return areas.some((a) => covered.includes(a));
}

/**
 * Whether a role may change things in one of `areas` (for the catalog area: approve or reject a model). The write rule of
 * `adminMay`, for the few GET routes that must be as closed as a write (OC-09 A2: a scan's shoot photos are shown only to
 * admins who may decide on the model, although the route that serves them is a GET). No role at all is refused.
 */
export function adminMayWrite(role: AdminRole | undefined, areas: readonly AdminArea[]): boolean {
  return role !== undefined && adminMay(role, areas, 'POST');
}

/** KVKK minimum: identity, tax and appeal files are for the people who decide, not for read-only roles (GENEL-04, as PRO-V1-1). */
export function assertDecidingRole(role: AdminRole | undefined): void {
  if (role && READ_ONLY_ROLES.includes(role)) {
    throw new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', message: 'Your admin role does not cover this.' });
  }
}
