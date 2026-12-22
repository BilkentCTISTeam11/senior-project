import { isUtf8 } from 'node:buffer';
import { Controller, Header, HttpCode, Inject, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { type Request } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime } from './payment-runtime';

@ApiExcludeController()
@Public()
@Controller('commerce/iyzico')
export class IyzicoWebhookController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(MARKETPLACE_PAYMENT) private readonly payment: MarketplaceRuntime | null,
  ) {}

  @Post('webhook')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async receive(@Req() request: Request): Promise<void> {
    if (!this.payment) throw new ServiceUnavailableException({ code: 'COMMERCE_SANDBOX_UNAVAILABLE' });
    const raw: unknown = request.body;
    const event = Buffer.isBuffer(raw) && isUtf8(raw)
      ? this.payment.verifyWebhook(raw.toString('utf8'), request.headers['x-iyz-signature-v3'])
      : null;
    if (!event) throw new UnauthorizedException({ code: 'COMMERCE_WEBHOOK_INVALID', message: 'Invalid payment notification.' });

    const { accountId, vault } = this.payment;
    const { conversationId, eventKey, paymentId, status, token } = event;
    try {
      const tokenDigest = vault.digest('token', accountId, token);
      const sealedToken = vault.seal(['notification', accountId, eventKey], token);
      await this.prisma.$transaction(async (tx) => {
        // Concurrent replays use the same inbox primary key and do not wake the attempt again.
        const inserted = await tx.commercePaymentNotification.createMany({
          data: [{ accountId, eventKey, conversationId, paymentId, status, tokenDigest, sealedToken }], skipDuplicates: true,
        });
        if (inserted.count) await tx.$executeRaw`
          UPDATE commerce_payment_attempts SET reconcile_wake_version = reconcile_wake_version + 1,
            reconcile_checks = CASE WHEN state = 'NO_CHARGE' AND reconcile_after IS NULL THEN 0 ELSE reconcile_checks END,
            reconcile_after = statement_timestamp() AT TIME ZONE 'UTC'
          WHERE account_id = ${accountId} AND conversation_id = ${conversationId}
            AND provider_payment_id IS NULL
            AND ((state IN ('DISPATCHING', 'AWAITING_BUYER', 'RECONCILING') AND reconcile_after IS NOT NULL)
              OR (state = 'NO_CHARGE' AND dispatch_claimed_at IS NOT NULL AND ${status} = 'SUCCESS'
                AND (reconcile_after IS NOT NULL OR reconcile_issue IS NULL)))
            AND (token_digest IS NULL OR token_digest = ${tokenDigest})
        `;
      });
    } catch {
      // The database error can include submitted parameters. Let iyzico retry without logging the payload.
      throw new ServiceUnavailableException({ code: 'COMMERCE_WEBHOOK_STORE_UNAVAILABLE', message: 'Payment notification storage is unavailable.' });
    }
  }
}
