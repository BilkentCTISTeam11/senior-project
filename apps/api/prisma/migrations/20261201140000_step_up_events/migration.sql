-- M4 (docs/architecture/mobile-admin-vendor-access.md O5): sign-in record types for the fresh check before risky actions.
-- Additive only. Nothing writes them while STEP_UP=off or AUTH_EVENTS=off.

-- AlterEnum
ALTER TYPE "AuthEventType" ADD VALUE 'STEP_UP';
ALTER TYPE "AuthEventType" ADD VALUE 'STEP_UP_FAILED';
ALTER TYPE "AuthEventType" ADD VALUE 'STEP_UP_WOULD_ASK';
