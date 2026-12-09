-- M5 (docs/architecture/mobile-admin-vendor-access.md O3): sessions bound to a key in the phone's secure hardware.
-- Additive only: a new table and two new sign-in record types. Nothing writes them while DEVICE_BINDING=off.

-- AlterEnum
ALTER TYPE "AuthEventType" ADD VALUE 'DEVICE_BOUND';
ALTER TYPE "AuthEventType" ADD VALUE 'DEVICE_CHECK_FAILED';

-- CreateTable
CREATE TABLE "devices" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "hardware_backed" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "devices_session_id_key" ON "devices"("session_id");

-- CreateIndex
CREATE INDEX "devices_user_id_idx" ON "devices"("user_id");

-- CreateIndex
CREATE INDEX "devices_last_used_at_idx" ON "devices"("last_used_at");

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
