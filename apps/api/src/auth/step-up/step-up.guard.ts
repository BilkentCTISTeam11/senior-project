import { applyDecorators, type CanActivate, type ExecutionContext, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiForbiddenResponse } from '@nestjs/swagger';
import { type Request } from 'express';
import { ApiErrorDto } from '../../common/dto/api-error.response';
import { requestSurface } from '../../common/surface';
import { type AuthUser } from '../auth.types';
import { StepUpService } from './step-up.service';

export const STEP_UP_KEY = 'keyif:stepUp';

/**
 * M4: marks a risky route (docs/architecture/mobile-admin-vendor-access.md, M4 notes, for the list). `name` is a short stable
 * label (`admin.team.role`) recorded in `log` mode. The guard is a route guard, so it runs after the global ones (JwtAuthGuard,
 * RolesGuard, TenantGuard): someone who may not use the route at all is refused by those first and never asked for a code.
 */
export const StepUp = (name: string) =>
  applyDecorators(
    SetMetadata(STEP_UP_KEY, name),
    UseGuards(StepUpGuard),
    ApiForbiddenResponse({ type: ApiErrorDto, description: 'STEP_UP_REQUIRED (STEP_UP=enforce): pass POST /auth/step-up, then retry' }),
  );

@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly stepUp: StepUpService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const name = this.reflector.getAllAndOverride<string | undefined>(STEP_UP_KEY, [context.getHandler(), context.getClass()]);
    const mode = this.stepUp.mode;
    if (!name || mode === 'off') return true;
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const user = req.user;
    // Every marked route needs a signed-in account; JwtAuthGuard has refused anything else already.
    if (!user) return true;
    if ((await this.stepUp.freshUntil(user)) !== null) return true;
    if (mode === 'log') {
      this.stepUp.wouldAsk(user, name, requestSurface(req));
      return true;
    }
    throw this.stepUp.required(await this.stepUp.methodFor(user));
  }
}
