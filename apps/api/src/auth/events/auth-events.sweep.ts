import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { DeviceService } from '../device/device.service';
import { AuthEventsService } from './auth-events.service';

export const AUTH_EVENTS_SWEEP_INTERVAL_MS = 60 * 60_000;

/**
 * M3 retention (MD6, 90 days). Runs every hour whatever AUTH_EVENTS says, so records written while the flag was on still go
 * after a switch-off. Never under NODE_ENV=test (tests call `runOnce`). Runs never overlap in this process; two processes
 * deleting the same old rows is harmless.
 */
@Injectable()
export class AuthEventsSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(AuthEventsSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<{ events: number; tokens: number }> | null = null;

  constructor(
    private readonly events: AuthEventsService,
    private readonly config: AppConfigService,
    private readonly devices: DeviceService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.tick(), AUTH_EVENTS_SWEEP_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  runOnce(now = new Date()): Promise<{ events: number; tokens: number }> {
    // M5: phone keys unused for 90 days go with the same sweep (whatever DEVICE_BINDING says).
    this.running ??= Promise.all([this.events.purgeExpired(now), this.devices.purgeStale(now)]).then(([r, devices]) => {
      if (devices) this.log.log({ event: 'devices.purged', devices });
      return r;
    }).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async tick(): Promise<void> {
    try {
      const r = await this.runOnce();
      if (r.events || r.tokens) this.log.log({ event: 'auth_events.purged', ...r });
    } catch (error) {
      this.log.error(`Auth events sweep failed: ${(error as Error)?.name ?? 'error'}`);
    }
  }
}
