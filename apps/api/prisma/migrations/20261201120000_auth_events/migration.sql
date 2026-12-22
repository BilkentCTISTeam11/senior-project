-- M3 (docs/architecture/mobile-admin-vendor-access.md O6): sign-in records (kept 90 days, MD6) and session ids on refresh tokens.
-- Additive only: nullable columns, a new type and a new table. Nothing writes the address columns or the table while AUTH_EVENTS=off.

-- CreateEnum
CREATE TYPE "AuthEventType" AS ENUM ('SIGN_IN', 'SIGN_IN_FAILED', 'SIGN_IN_DELAYED', 'MFA_FAILED', 'TOKEN_REUSE', 'SESSION_CLOSED');

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "country" TEXT,
ADD COLUMN     "ip_prefix" TEXT,
ADD COLUMN     "revoke_reason" TEXT,
ADD COLUMN     "session_id" TEXT,
ADD COLUMN     "signed_in_at" TIMESTAMP(3),
ADD COLUMN     "surface" TEXT;

-- CreateTable
CREATE TABLE "auth_events" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" "AuthEventType" NOT NULL,
    "reason" TEXT,
    "surface" TEXT,
    "method" TEXT,
    "device_label" TEXT,
    "device_key" TEXT,
    "ip_prefix" TEXT,
    "country" TEXT,
    "session_id" TEXT,
    "actor_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "auth_events_user_id_created_at_idx" ON "auth_events"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "auth_events_created_at_idx" ON "auth_events"("created_at");

-- CreateIndex
CREATE INDEX "refresh_tokens_session_id_idx" ON "refresh_tokens"("session_id");

-- AddForeignKey
ALTER TABLE "auth_events" ADD CONSTRAINT "auth_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
