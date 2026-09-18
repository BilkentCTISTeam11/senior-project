import { SetMetadata } from '@nestjs/common';
import { type Role } from '../../generated/prisma/client';

export const ROLES_KEY = 'keyif:roles';

/** FR-ACC-04: restricts a route to the listed roles. ADMIN never bypasses this implicitly. */
export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);
