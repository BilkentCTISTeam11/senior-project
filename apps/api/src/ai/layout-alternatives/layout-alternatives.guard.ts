import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';

/** AI_DESIGN_ALTERNATIVES_DEV=off (the default) makes every layout-alternatives route a plain 404 before any parameter pipe or work runs. */
@Injectable()
export class LayoutAlternativesFlagGuard implements CanActivate {
  constructor(private readonly config: AppConfigService) {}

  canActivate(): boolean {
    if (!this.config.aiDesignAlternativesDev) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return true;
  }
}
