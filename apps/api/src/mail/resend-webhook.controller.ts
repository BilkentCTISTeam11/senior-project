import { BadRequestException, Controller, HttpCode, Logger, NotFoundException, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { type Request } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { emailSha256, type SuppressionReason } from './mail-suppression.service';
import { verifySvixSignature } from './svix-signature';

interface ResendEvent {
  type?: unknown;
  data?: {
    to?: unknown;
    bounce?: { type?: unknown; subType?: unknown };
    suppressed?: { type?: unknown };
  };
}

/** What an event means for its recipients: a mark to record, or nothing (soft bounce, delivery, open, …). */
export function classifyResendEvent(event: ResendEvent): { reason: SuppressionReason; detail: string | null } | null {
  const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v.slice(0, 60) : null);
  switch (event.type) {
    case 'email.bounced': {
      // Resend documents email.bounced as a permanent rejection; its bounce.type says Permanent (hard), Transient/Temporary
      // (soft) or Undetermined. Only a hard bounce (or one without a type) marks the address.
      const type = str(event.data?.bounce?.type);
      if (type && type !== 'Permanent') return null;
      return { reason: 'bounce', detail: `${type ?? 'Permanent'}/${str(event.data?.bounce?.subType) ?? 'General'}` };
    }
    case 'email.complained':
      return { reason: 'complaint', detail: null };
    case 'email.suppressed':
      // Resend refused to send because the address is already on its suppression list.
      return { reason: 'suppressed', detail: str(event.data?.suppressed?.type) };
    default:
      return null;
  }
}

/** `data.to`: an array of addresses (or one string); a "Name <address>" form is reduced to the address. */
export function recipientsOf(event: ResendEvent): string[] {
  const raw = event.data?.to;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return list
    .filter((v): v is string => typeof v === 'string')
    .map((v) => (/<([^>]+)>/.exec(v)?.[1] ?? v).trim().toLowerCase())
    .filter((v) => v.includes('@'))
    .slice(0, 50);
}

/**
 * Resend delivery events (MAIL_BOUNCE_TRACKING=on). The body is read raw (body-parsers.ts) because the Svix signature covers
 * the exact bytes. 404 while the flag is off; 503 while RESEND_WEBHOOK_SECRET is unset; 401 for a missing, stale or wrong
 * signature. A delivery is applied once per event id (`svix-id`); a retry answers 200 without applying it again. The address
 * is never logged or stored, only its SHA-256.
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller('webhooks')
export class ResendWebhookController {
  private readonly log = new Logger(ResendWebhookController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  @Post('resend')
  @HttpCode(200)
  async resend(@Req() req: Request): Promise<{ received: true; duplicate?: true }> {
    const { bounceTracking, resendWebhookSecret } = this.config.mail;
    if (!bounceTracking) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    if (!resendWebhookSecret) {
      this.log.error('Resend webhook refused: RESEND_WEBHOOK_SECRET is not set');
      throw new ServiceUnavailableException({ code: 'WEBHOOK_NOT_CONFIGURED', message: 'The webhook is not configured.' });
    }
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body)) throw new BadRequestException({ code: 'WEBHOOK_BODY', message: 'Expected a JSON body.' });
    const header = (name: string) => {
      const v = req.headers[name];
      return Array.isArray(v) ? v[0] : v;
    };
    const id = header('svix-id');
    const verdict = verifySvixSignature(resendWebhookSecret, { id, timestamp: header('svix-timestamp'), signature: header('svix-signature') }, body);
    if (verdict !== 'ok') {
      this.log.warn({ verdict }, 'Resend webhook refused: signature');
      throw new UnauthorizedException({ code: 'WEBHOOK_SIGNATURE_INVALID', message: 'The webhook signature is invalid.' });
    }
    let event: ResendEvent;
    try {
      event = JSON.parse(body.toString('utf8')) as ResendEvent;
    } catch {
      throw new BadRequestException({ code: 'INVALID_JSON', message: 'The request body is not valid JSON.' });
    }
    const type = typeof event.type === 'string' ? event.type.slice(0, 60) : 'unknown';
    const mark = classifyResendEvent(event);
    const recipients = mark ? recipientsOf(event) : [];
    // ON CONFLICT DO NOTHING on the event id: a retried (or concurrent) delivery of the same event inserts nothing and is
    // answered as a duplicate. Any other failure rolls the event row back too, so Resend's retry applies it later.
    const applied = await this.prisma.$transaction(async (tx) => {
      const inserted = await tx.mailWebhookEvent.createMany({ data: [{ id: id!.slice(0, 120), provider: 'resend', type }], skipDuplicates: true });
      if (inserted.count === 0) return false;
      for (const address of recipients) {
        const key = emailSha256(address);
        await tx.mailSuppression.upsert({
          where: { emailSha256: key },
          create: { emailSha256: key, reason: mark!.reason, detail: mark!.detail, lastEventId: id! },
          update: { reason: mark!.reason, detail: mark!.detail, lastEventId: id! },
        });
        this.log.warn({ ref: key.slice(0, 12), reason: mark!.reason, detail: mark!.detail }, 'address marked undeliverable');
      }
      return true;
    });
    if (!applied) return { received: true, duplicate: true };
    return { received: true };
  }
}
