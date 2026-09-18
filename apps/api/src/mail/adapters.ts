import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { Resend } from 'resend';
import { type MailMessage, MailerPort } from './mailer.port';

@Injectable()
export class SmtpMailer extends MailerPort {
  private readonly transport: Transporter;

  constructor(
    private readonly from: string,
    host: string,
    port: number,
  ) {
    super();
    this.transport = nodemailer.createTransport({ host, port, secure: false });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}

@Injectable()
export class ResendMailer extends MailerPort {
  private readonly client: Resend;

  constructor(
    private readonly from: string,
    apiKey: string,
  ) {
    super();
    this.client = new Resend(apiKey);
  }

  async send(message: MailMessage): Promise<void> {
    const { error } = await this.client.emails.send({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    if (error) throw new Error(`Resend: ${error.name}: ${error.message}`);
  }
}

/** Logs instead of sending; used in tests and when no provider is configured. */
@Injectable()
export class NoopMailer extends MailerPort {
  private readonly log = new Logger('Mail');
  readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    this.log.debug(`(noop) to=${message.to} subject="${message.subject}"`);
  }
}
