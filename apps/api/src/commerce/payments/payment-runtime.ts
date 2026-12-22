import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { verifyCheckoutWebhook } from './iyzico-wire';
import { IyzicoSandboxProvider } from './iyzico-sandbox';
import { type MarketplacePaymentProvider } from './marketplace-provider';

export const MARKETPLACE_PAYMENT = Symbol('MarketplacePayment');

export interface MarketplaceRuntime {
  accountId: string;
  checkoutReady: boolean;
  bankChangesReady?: boolean;
  provider: MarketplacePaymentProvider;
  vault: PaymentVault;
  verifyWebhook(body: string, signature: unknown): ReturnType<typeof verifyCheckoutWebhook>;
}

/** Separate keys for at-rest encryption and equality checks, derived from a dedicated sandbox secret. */
export class PaymentVault {
  private readonly encryptionKey: Buffer;
  private readonly digestKey: Buffer;

  constructor(seed: Buffer) {
    if (seed.length !== 32) throw new Error('Invalid iyzico sandbox payload key');
    this.encryptionKey = Buffer.from(hkdfSync('sha256', seed, '', 'renoda/iyzico/encryption/v1', 32));
    this.digestKey = Buffer.from(hkdfSync('sha256', seed, '', 'renoda/iyzico/digest/v1', 32));
  }

  digest(purpose: 'token' | 'checkout' | 'seller' | 'bank-iban' | 'bank-profile', accountId: string, value: string) {
    return createHmac('sha256', this.digestKey).update(JSON.stringify([purpose, accountId, value])).digest('hex');
  }

  sellerDigest(accountId: string, vendorId: string, providerKey: string) {
    return this.digest('seller', accountId, JSON.stringify([vendorId, providerKey]));
  }

  seal(context: string[], value: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify(context)));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64url');
  }

  open(context: string[], value: string) {
    const binary = Buffer.from(value, 'base64url');
    if (binary.length < 28) throw new Error('Invalid iyzico sandbox payload');
    const decoder = createDecipheriv('aes-256-gcm', this.encryptionKey, binary.subarray(0, 12));
    decoder.setAAD(Buffer.from(JSON.stringify(context)));
    decoder.setAuthTag(binary.subarray(12, 28));
    return Buffer.concat([decoder.update(binary.subarray(28)), decoder.final()]).toString('utf8');
  }
}

export function marketplaceRuntime(config: AppConfigService): MarketplaceRuntime | null {
  if (config.get('IYZICO_SANDBOX_ENABLED') !== 'on') return null;
  const accountId = config.get('IYZICO_SANDBOX_ACCOUNT_ID')!;
  const callbackOrigin = config.get('IYZICO_SANDBOX_CALLBACK_ORIGIN')!;
  const payloadKey = config.get('IYZICO_SANDBOX_PAYLOAD_KEY')!;
  const secretKey = config.get('IYZICO_SANDBOX_SECRET_KEY')!;
  if (!/^[A-Za-z0-9_-]{43}$/.test(payloadKey)) throw new Error('Invalid iyzico sandbox payload key');
  return {
    accountId,
    checkoutReady: false,
    bankChangesReady: false,
    vault: new PaymentVault(Buffer.from(payloadKey, 'base64url')),
    verifyWebhook: (body, signature) => verifyCheckoutWebhook(body, signature, secretKey, accountId),
    provider: new IyzicoSandboxProvider({
      accountId,
      apiKey: config.get('IYZICO_SANDBOX_API_KEY')!,
      secretKey,
      callbackOrigin,
    }),
  };
}
