import { Global, Module } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { NoopMailer, ResendMailer, SmtpMailer } from './adapters';
import { MailSuppressionService } from './mail-suppression.service';
import { MailService } from './mail.service';
import { MailerPort } from './mailer.port';
import { ResendWebhookController } from './resend-webhook.controller';

@Global()
@Module({
  controllers: [ResendWebhookController],
  providers: [
    {
      provide: MailerPort,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService): MailerPort => {
        const { provider, from, smtpHost, smtpPort, resendApiKey } = config.mail;
        if (config.isTest || provider === 'noop') return new NoopMailer();
        if (provider === 'resend') {
          if (!resendApiKey) throw new Error('MAIL_PROVIDER=resend requires RESEND_API_KEY');
          return new ResendMailer(from, resendApiKey);
        }
        return new SmtpMailer(from, smtpHost, smtpPort);
      },
    },
    MailSuppressionService,
    MailService,
  ],
  exports: [MailerPort, MailService, MailSuppressionService],
})
export class MailModule {}
