-- M9-3b: detector consent API (spec M9-3 §3.1/§3.2). Additive only.
--  * four new consent types (separately granted and withdrawn): DETECTOR, OBJECT_PHOTOS, OBJECT_PHOTOS_GEN, TRAINING.
--  * evidence columns on user_consents: the sha256 of the shown text, its locale and the client. Existing rows keep NULL.
-- The new enum values are not used in this file (Postgres cannot use an enum value in the transaction that adds it).
ALTER TYPE "ConsentType" ADD VALUE 'DETECTOR';
ALTER TYPE "ConsentType" ADD VALUE 'OBJECT_PHOTOS';
ALTER TYPE "ConsentType" ADD VALUE 'OBJECT_PHOTOS_GEN';
ALTER TYPE "ConsentType" ADD VALUE 'TRAINING';

ALTER TABLE "user_consents" ADD COLUMN "text_sha256" TEXT;
ALTER TABLE "user_consents" ADD COLUMN "locale" TEXT;
ALTER TABLE "user_consents" ADD COLUMN "client" TEXT;
ALTER TABLE "user_consents" ADD CONSTRAINT "user_consents_text_sha256_shape" CHECK ("text_sha256" IS NULL OR "text_sha256" ~ '^[0-9a-f]{64}$');
