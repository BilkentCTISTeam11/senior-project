import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Request } from 'express';
import { ADMIN_AREA_KEY, type AdminArea, type AdminContext, adminMay, effectiveAreas, NOT_ON_PHONE_KEY } from '../../admin/admin-access';
import { requestSurface } from '../../common/surface';
import { AppConfigService } from '../../config/app-config.service';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { AdminMemberStatus, Role } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { type AuthUser } from '../auth.types';

/**
 * FR-ACC-04: a vendor endpoint hit with an end-user token answers 403.
 * Admin routes do not trust the role inside the token: the account and its admin membership (A14) are read on
 * every request, so revoking admin rights, disabling a member or changing their role takes effect at once
 * instead of at token expiry. The route's console area (`@AdminAreas`) must be one the member's role covers.
 * M1: on the phone (`X-Renoda-Surface: app`) the role keeps only the phone areas (`APP_ADMIN_AREAS`), no route is reserved to
 * SUPER_ADMIN, and `@NotOnPhone()` routes are refused for everyone, whatever the surface enforcement setting says.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const { user } = req;
    if (!user || !required.includes(user.role)) throw forbidden();

    if (required.includes(Role.ADMIN) && user.role === Role.ADMIN) {
      const live = await this.prisma.user.findUnique({
        where: { id: user.id },
        select: { role: true, deletedAt: true, adminMember: { select: { role: true, status: true } } },
      });
      if (!live || live.deletedAt || live.role !== Role.ADMIN) throw forbidden();
      const member = live.adminMember;
      if (!member || member.status !== AdminMemberStatus.ACTIVE) {
        throw new ForbiddenException({ code: 'ADMIN_DISABLED', message: 'This admin account is disabled.' });
      }
      // M2: once the code is required, an admin session signed in without it (issued before the switch) ends here at once.
      if (this.config.mfa.admin === 'required' && !user.amr?.includes('otp')) {
        throw new UnauthorizedException({ code: 'SESSION_MFA_REQUIRED', message: 'Sign in again with your sign-in code.' });
      }
      const areas = this.reflector.getAllAndOverride<AdminArea[] | undefined>(ADMIN_AREA_KEY, [context.getHandler(), context.getClass()]);
      const ctx: AdminContext = requestSurface(req) === 'app' ? { phoneAreas: this.config.appAdmin.areas } : {};
      // Routes shared with other roles (e.g. inquiries) carry no area and are not console routes.
      const consoleRoute = required.length === 1;
      if (consoleRoute) {
        const onPhone = ctx.phoneAreas !== undefined;
        if (!adminMay(member.role, areas, req.method, ctx)) {
          // Allowed on the computer but not here: say so, so the phone can point to the console instead of "no rights".
          throw onPhone && adminMay(member.role, areas, req.method) ? notOnPhone() : areaForbidden();
        }
        if (onPhone && this.reflector.getAllAndOverride<boolean | undefined>(NOT_ON_PHONE_KEY, [context.getHandler(), context.getClass()])) {
          throw notOnPhone();
        }
      }
      user.adminRole = member.role;
      user.adminAreas = effectiveAreas(member.role, ctx);
    }
    return true;
  }
}

const areaForbidden = () => new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', message: 'Your admin role does not cover this.' });
const notOnPhone = () =>
  new ForbiddenException({ code: 'ADMIN_NOT_ON_PHONE', message: 'This part of the console is only available on the computer.' });

const forbidden = () =>
  new ForbiddenException({ code: 'ROLE_FORBIDDEN', message: 'Not allowed for this account.' });
