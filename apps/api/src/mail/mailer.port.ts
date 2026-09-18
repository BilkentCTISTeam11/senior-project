/**
 * NFR-MNT-06-style port: the rest of the API sends mail through this interface only.
 * Adapters: SMTP (Mailpit in dev), Resend (prod), Noop (tests).
 */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export abstract class MailerPort {
  abstract send(message: MailMessage): Promise<void>;
}
