-- AlterTable
ALTER TABLE "vendor_profiles" ADD COLUMN     "contact_prefs" JSONB,
ADD COLUMN     "cover_url" TEXT,
ADD COLUMN     "delivery_regions" TEXT,
ADD COLUMN     "logo_url" TEXT,
ADD COLUMN     "prep_time" TEXT,
ADD COLUMN     "return_period" TEXT,
ADD COLUMN     "return_terms" TEXT;

-- AlterTable
ALTER TABLE "store_locations" ADD COLUMN     "appointment_only" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "opening_hours" JSONB,
ADD COLUMN     "pin_deviation_m" INTEGER,
ADD COLUMN     "verified_at" TIMESTAMP(3);

