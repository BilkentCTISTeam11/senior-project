import { Global, Module } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { NoopMailer, ResendMailer, SmtpMailer } from './adapters';
import { MailService } from './mail.service';
import { MailerPort } from './mailer.port';

@Global()
@Module({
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
    MailService,
  ],
  exports: [MailerPort, MailService],
})
export class MailModule {}
