import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Request } from 'express';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { type Role } from '../../generated/prisma/client';
import { type AuthUser } from '../auth.types';

/** FR-ACC-04: a vendor endpoint hit with an end-user token answers 403. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const { user } = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    if (!user || !required.includes(user.role)) {
      throw new ForbiddenException({ code: 'ROLE_FORBIDDEN', message: 'Not allowed for this account.' });
    }
    return true;
  }
}
