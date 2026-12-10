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
      // The event key is the only unique input. Concurrent replays use the same primary key.
      await this.prisma.commercePaymentNotification.createMany({
        data: [{
          accountId, eventKey, conversationId, paymentId, status,
          tokenDigest: vault.digest('token', accountId, token),
          sealedToken: vault.seal(['notification', accountId, eventKey], token),
        }],
        skipDuplicates: true,
      });
    } catch {
      // The database error can include submitted parameters. Let iyzico retry without logging the payload.
      throw new ServiceUnavailableException({ code: 'COMMERCE_WEBHOOK_STORE_UNAVAILABLE', message: 'Payment notification storage is unavailable.' });
    }
  }
}
