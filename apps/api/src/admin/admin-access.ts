import { SetMetadata } from '@nestjs/common';
import { AdminRole } from '../generated/prisma/client';

/**
 * A14 Admin rolleri: which part of the console each role works in. Roles are fixed in code (no "Rol ekle"): a
 * role is a promise about what someone can change, and every controller declares its area below.
 * - SUPER_ADMIN: everything, including the admin team itself;
 * - ANALYST: reads every area, changes nothing;
 * - the others: their areas, read and write. The audit log is readable by every role.
 */
export const ADMIN_AREAS = ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'] as const;
export type AdminArea = (typeof ADMIN_AREAS)[number];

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

export function adminMay(role: AdminRole, areas: readonly AdminArea[] | undefined, method: string): boolean {
  if (role === AdminRole.SUPER_ADMIN) return true;
  if (READ_ONLY_ROLES.includes(role) && !SAFE_METHODS.has(method.toUpperCase())) return false;
  if (!areas || areas.length === 0) return false;
  return areas.some((a) => ROLE_AREAS[role].includes(a));
}

/**
 * Whether a role may change things in one of `areas` (for the catalog area: approve or reject a model). The write rule of
 * `adminMay`, for the few GET routes that must be as closed as a write (OC-09 A2: a scan's shoot photos are shown only to
 * admins who may decide on the model, although the route that serves them is a GET). No role at all is refused.
 */
export function adminMayWrite(role: AdminRole | undefined, areas: readonly AdminArea[]): boolean {
  return role !== undefined && adminMay(role, areas, 'POST');
}
