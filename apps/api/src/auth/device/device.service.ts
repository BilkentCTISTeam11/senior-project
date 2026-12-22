import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { type AuthUser } from '../auth.types';
import { AuthEventsService } from '../events/auth-events.service';
import { type ClientInfo } from '../events/client-info';
import { bindMessage, parseP256PublicKey, refreshMessage, verifyDeviceSignature } from './device-signature';

export type DeviceBindingMode = 'off' | 'log' | 'enforce';
export type DevicePlatform = 'ios' | 'android';

/**
 * A session may bind its key only this soon after its sign-in: a token stolen later cannot attach the thief's key. Long enough
 * for the app's retry before its first refresh (about 14 minutes after sign-in with the 15-minute access token).
 */
export const DEVICE_BIND_WINDOW_SECONDS = 20 * 60;
/** Keys not used for this long are deleted by the hourly sweep (longer than any refresh token lives). */
export const DEVICE_RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;

export const deviceBindingOff = () => new NotFoundException({ code: 'DEVICE_BINDING_OFF', message: 'Device binding is not switched on.' });

type CheckFailure = 'missing' | 'invalid' | 'unbound';
const REFUSAL: Record<CheckFailure, { code: string; message: string }> = {
  missing: { code: 'DEVICE_SIGNATURE_REQUIRED', message: 'This session is bound to a phone. Sign in again.' },
  invalid: { code: 'DEVICE_SIGNATURE_INVALID', message: 'This session is bound to another phone. Sign in again.' },
  unbound: { code: 'DEVICE_BINDING_REQUIRED', message: 'Sign in again on this phone.' },
};

export interface RefreshCheck {
  userId: string;
  /** The M3 session id of the presented refresh token (`sid`, or the row's). */
  sessionId?: string;
  /** The surface the session was minted on (the refresh-token row); a phone session stays a phone session on every host. */
  mintedSurface?: string | null;
  refreshToken: string;
  signature?: string;
  surface?: string;
  client?: ClientInfo;
}

/**
 * M5 (docs/architecture/mobile-admin-vendor-access.md O3): sessions bound to a key in the phone's secure hardware.
 *
 * Right after sign-in the app creates a non-exportable P-256 key and registers its public half for the session
 * (`POST /auth/device`, with a signature that proves it holds the key). From then on every refresh of that session carries a
 * signature over the refresh token; a copied refresh token is useless without the phone.
 *
 * `off`: nothing here runs (no query on refresh). `log`: checks are made and failures recorded, never refused. `enforce`: a bound
 * session must sign; an unbound session is refused only on the phone (`app`) surface, so web cookie sessions keep working.
 */
@Injectable()
export class DeviceService {
  private readonly log = new Logger(DeviceService.name);
  /** Tests move the clock. */
  now: () => number = Date.now;

  constructor(
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly events: AuthEventsService,
  ) {}

  get mode(): DeviceBindingMode {
    return this.config.deviceBinding;
  }

  /** POST /auth/device. Idempotent for the same key; a session never changes its key. */
  async bind(
    user: AuthUser,
    input: { publicKey: string; proof: string; platform: DevicePlatform; hardwareBacked: boolean },
    ctx: { surface?: string; client?: ClientInfo } = {},
  ): Promise<{ deviceId: string; boundAt: string }> {
    if (this.mode === 'off') throw deviceBindingOff();
    // A token from before M3 has no session id: there is nothing to bind to (the client refreshes, which adopts one, but by then
    // the bind window of that old session has passed; it binds at its next sign-in).
    if (!user.sid) throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired. Sign in again.' });
    const key = parseP256PublicKey(input.publicKey);
    if (!key) throw new BadRequestException({ code: 'DEVICE_KEY_INVALID', message: 'The device key must be an EC P-256 public key.' });
    if (!verifyDeviceSignature(key, bindMessage(user.sid, input.publicKey), input.proof)) {
      throw new BadRequestException({ code: 'DEVICE_PROOF_INVALID', message: 'The device key proof does not match.' });
    }
    const existing = await this.prisma.device.findUnique({ where: { sessionId: user.sid } });
    if (existing) return this.sameKey(existing, user, input.publicKey);
    const nowS = Math.floor(this.now() / 1000);
    if (!user.sat || nowS - user.sat > DEVICE_BIND_WINDOW_SECONDS || user.sat - nowS > 60) {
      throw new ConflictException({ code: 'DEVICE_BIND_TOO_LATE', message: 'A session binds its device right after sign-in. Sign in again.' });
    }
    try {
      const row = await this.prisma.device.create({
        data: { userId: user.id, sessionId: user.sid, publicKey: input.publicKey, platform: input.platform, hardwareBacked: input.hardwareBacked },
      });
      void this.events.record({
        userId: user.id,
        type: 'DEVICE_BOUND',
        method: input.platform,
        reason: input.hardwareBacked ? 'hardware' : 'software',
        sessionId: user.sid,
        surface: ctx.surface,
        client: ctx.client,
      });
      return { deviceId: row.id, boundAt: row.createdAt.toISOString() };
    } catch (err) {
      // Two binds of one session at once: the first wins, the second is judged against it.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await this.prisma.device.findUnique({ where: { sessionId: user.sid } });
        if (winner) return this.sameKey(winner, user, input.publicKey);
      }
      throw err;
    }
  }

  private sameKey(row: { id: string; userId: string; publicKey: string; createdAt: Date }, user: AuthUser, publicKey: string) {
    if (row.userId !== user.id || row.publicKey !== publicKey) {
      throw new ConflictException({ code: 'DEVICE_ALREADY_BOUND', message: 'This session is already bound to another key.' });
    }
    return { deviceId: row.id, boundAt: row.createdAt.toISOString() };
  }

  /**
   * Called by AuthService.refresh after the presented token is proven genuine and live, before it is rotated: a refused refresh
   * neither consumes the token nor raises the theft alarm. Throws only in `enforce`.
   */
  async checkRefresh(check: RefreshCheck): Promise<void> {
    const mode = this.mode;
    if (mode === 'off') return;
    const device = check.sessionId ? await this.prisma.device.findUnique({ where: { sessionId: check.sessionId } }) : null;
    if (device && device.userId === check.userId) {
      if (!check.signature) return this.fail(mode, 'missing', check);
      if (!verifyDeviceSignature(device.publicKey, refreshMessage(check.refreshToken), check.signature)) return this.fail(mode, 'invalid', check);
      void this.prisma.device
        .update({ where: { id: device.id }, data: { lastUsedAt: new Date(this.now()) } })
        .catch(() => undefined);
      return;
    }
    // Only phone sessions must be bound; the web's cookie sessions never are. A session minted on the phone counts whatever host
    // the refresh comes through, so a token copied off an unbound phone cannot be redeemed through a web host instead.
    if (check.surface === 'app' || check.mintedSurface === 'app') return this.fail(mode, 'unbound', check);
  }

  private fail(mode: DeviceBindingMode, reason: CheckFailure, check: RefreshCheck): void {
    if (this.events.enabled) {
      void this.events.record({ userId: check.userId, type: 'DEVICE_CHECK_FAILED', reason, sessionId: check.sessionId, surface: check.surface, client: check.client });
    } else {
      this.log.warn({ userId: check.userId, reason, surface: check.surface, mode }, 'device check failed on refresh');
    }
    if (mode === 'enforce') throw new UnauthorizedException(REFUSAL[reason]);
  }

  /** Sign-out of a session: its key is no longer needed. Never fails the sign-out. */
  async forgetSession(sessionId: string | undefined): Promise<void> {
    if (!sessionId) return;
    await this.prisma.device.deleteMany({ where: { sessionId } }).catch(() => undefined);
  }

  /** Hourly, from AuthEventsSweep, whatever the flag says. */
  async purgeStale(now = new Date()): Promise<number> {
    const r = await this.prisma.device.deleteMany({ where: { lastUsedAt: { lt: new Date(now.getTime() - DEVICE_RETENTION_DAYS * DAY_MS) } } });
    return r.count;
  }
}
