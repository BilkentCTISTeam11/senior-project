import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Request } from 'express';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { Role } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { type AuthUser } from '../auth.types';

/**
 * FR-ACC-04: a vendor endpoint hit with an end-user token answers 403.
 * Admin routes do not trust the role inside the token: the account is read on every request, so revoking
 * admin rights (or deleting the account) takes effect at once instead of at token expiry.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const { user } = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    if (!user || !required.includes(user.role)) throw forbidden();

    if (required.includes(Role.ADMIN) && user.role === Role.ADMIN) {
      const live = await this.prisma.user.findUnique({
        where: { id: user.id },
        select: { role: true, deletedAt: true },
      });
      if (!live || live.deletedAt || live.role !== Role.ADMIN) throw forbidden();
    }
    return true;
  }
}

const forbidden = () =>
  new ForbiddenException({ code: 'ROLE_FORBIDDEN', message: 'Not allowed for this account.' });
