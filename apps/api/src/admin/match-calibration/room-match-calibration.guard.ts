import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { type Request } from 'express';
import { type AuthUser } from '../../auth/auth.types';
import { RoomMatchCalibrationService } from './room-match-calibration.service';

/**
 * M9-4 P1d (spec 2): runs after the global RolesGuard (403 for a non-admin, SUPER_ADMIN only), then answers 404 CALIBRATION_DISABLED to every admin
 * that is not one of the owner's accounts, and to everybody while the flag or an allowlist is off. The page is invisible to anyone else.
 */
@Injectable()
export class RoomMatchCalibrationGuard implements CanActivate {
  constructor(private readonly service: RoomMatchCalibrationService) {}

  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    this.service.assertAccess(user?.id ?? '');
    return true;
  }
}
