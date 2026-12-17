/**
 * The placeholders `openapi-export.ts` builds the document with, and their early use under `KEYIF_NO_DOTENV=1`.
 *
 * Imported for its side effect BEFORE `AppModule`: ConfigModule validates the environment while `AppModule` is imported. With
 * the `.env` files read (the default) they supply the required values there, and `openapi-export.ts` applies these
 * placeholders afterwards, exactly as before. With `KEYIF_NO_DOTENV=1` nothing else supplies them, so they are applied
 * here, first. Only placeholders: no value of a real environment.
 */
import { dotenvDisabled } from './config/env-file';

export const OPENAPI_PLACEHOLDERS: Readonly<Record<string, string>> = {
  DATABASE_URL: 'postgresql://placeholder:placeholder@localhost:5432/keyif',
  JWT_ACCESS_SECRET: 'placeholder-access-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'placeholder-refresh-secret-at-least-32-characters',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'placeholder',
  S3_ACCESS_KEY_ID: 'placeholder',
  S3_SECRET_ACCESS_KEY: 'placeholder',
  ASSET_PUBLIC_URL: 'http://localhost:9000/placeholder',
};

export function applyOpenApiPlaceholders(env: NodeJS.ProcessEnv = process.env): void {
  for (const [key, value] of Object.entries(OPENAPI_PLACEHOLDERS)) env[key] ??= value;
}

if (dotenvDisabled()) applyOpenApiPlaceholders();
