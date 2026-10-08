import { SetMetadata } from '@nestjs/common';
import { Role } from '../../generated/prisma/client';

export const ROLES_KEY = 'keyif:roles';

/** FR-ACC-04: restricts a route to the listed roles. ADMIN never bypasses this implicitly. */
export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);

/**
 * Customer-side routes (rooms, designs, favorites, opening inquiries, the end-user plan). Vendor accounts have no
 * customer side and get 403 ROLE_FORBIDDEN; admins keep their existing access. Public routes stay unannotated.
 */
export const CustomerOnly = (): MethodDecorator & ClassDecorator => Roles(Role.END_USER, Role.ADMIN);
