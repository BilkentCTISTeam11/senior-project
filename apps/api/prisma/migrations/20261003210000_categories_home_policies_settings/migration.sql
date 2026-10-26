-- Faz 4 (A12 categories, A13 home curation, A17 policies, A18 settings).
-- Backfill: four ACTIVE v1.0 policies describing the rules the platform already enforces (vendor acceptance
-- checklist, product checks of A11, review report reasons, the V30 appeal window). No existing row changes;
-- categories.status defaults to ACTIVE.
-- Rollback: DROP TABLE system_settings, policy_versions, policies, home_modules, category_fields;
-- DROP TYPE "PolicyVersionStatus", "HomeModuleStatus", "HomeModuleType", "CategoryFieldType";
-- ALTER TABLE categories DROP COLUMN status; DROP TYPE "CategoryStatus".

CREATE TYPE "CategoryStatus" AS ENUM ('ACTIVE', 'HIDDEN');
CREATE TYPE "CategoryFieldType" AS ENUM ('SELECT', 'MULTI_SELECT', 'NUMBER_UNIT', 'TEXT');
CREATE TYPE "HomeModuleType" AS ENUM ('HERO', 'FEATURED_VENDORS', 'EDITORS_PICK', 'NEW_ARRIVALS', 'BY_ROOM');
CREATE TYPE "HomeModuleStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');
CREATE TYPE "PolicyVersionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

ALTER TABLE "categories" ADD COLUMN     "status" "CategoryStatus" NOT NULL DEFAULT 'ACTIVE';

CREATE TABLE "category_fields" (
    "id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "CategoryFieldType" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "category_fields_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "category_fields_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{1,39}$'),
    CONSTRAINT "category_fields_label_check" CHECK (char_length("label") BETWEEN 1 AND 60)
);

CREATE TABLE "home_modules" (
    "id" TEXT NOT NULL,
    "type" "HomeModuleType" NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "status" "HomeModuleStatus" NOT NULL DEFAULT 'DRAFT',
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "config" JSONB NOT NULL DEFAULT '{}',
    "updated_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "home_modules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "home_modules_window_check" CHECK ("starts_at" IS NULL OR "ends_at" IS NULL OR "starts_at" < "ends_at")
);

CREATE TABLE "policies" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "policy_versions" (
    "id" TEXT NOT NULL,
    "policy_id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" "PolicyVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "summary" TEXT NOT NULL,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "created_by_id" TEXT,
    "published_at" TIMESTAMP(3),
    "published_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "policy_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);

CREATE UNIQUE INDEX "category_fields_category_id_key_key" ON "category_fields"("category_id", "key");
CREATE INDEX "home_modules_status_sort_order_idx" ON "home_modules"("status", "sort_order");
CREATE UNIQUE INDEX "policies_key_key" ON "policies"("key");
CREATE UNIQUE INDEX "policy_versions_policy_id_version_key" ON "policy_versions"("policy_id", "version");
-- One live version and one open draft per policy, whatever two admins do at the same time.
CREATE UNIQUE INDEX "policy_versions_one_active" ON "policy_versions"("policy_id") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "policy_versions_one_draft" ON "policy_versions"("policy_id") WHERE "status" = 'DRAFT';

ALTER TABLE "category_fields" ADD CONSTRAINT "category_fields_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "policies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "policies" ("id", "key", "title") VALUES
  ('01a10300-0000-7000-8000-000000000001', 'vendor-acceptance', 'Vendor kabul kriterleri'),
  ('01a10300-0000-7000-8000-000000000002', 'product-publishing', 'Ürün yayın kuralları'),
  ('01a10300-0000-7000-8000-000000000003', 'review-community', 'Yorum topluluk kuralları'),
  ('01a10300-0000-7000-8000-000000000004', 'appeal-process', 'İtiraz süreci');

INSERT INTO "policy_versions" ("id", "policy_id", "version", "status", "summary", "rules", "published_at", "updated_at") VALUES
  ('01a10300-0000-7000-8000-000000000011', '01a10300-0000-7000-8000-000000000001', '1.0', 'ACTIVE',
   'Bir mağaza başvurusunun onaylanmadan önce karşılaması gerekenler (A02/A27 inceleme kontrolü).',
   '[{"title":"İletişim bilgileri","detail":"E-posta doğrulanmış, telefonla teyit edilmiş","required":true},{"title":"Vergi levhası","detail":"Güncel vergi levhası yüklenmiş ve incelenmiş","required":true},{"title":"Yetkili","detail":"İmza sirküsü veya yetkili kimliği","required":true},{"title":"Mağaza konumu","detail":"Pin ile adres arasındaki fark doğrulanmış","required":true},{"title":"İlk katalog","detail":"En az bir taslak ürün","required":false}]',
   CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('01a10300-0000-7000-8000-000000000012', '01a10300-0000-7000-8000-000000000002', '1.0', 'ACTIVE',
   'Ürünlerin yayında kalması için karşılaması gereken bilgi ve görsel standartları (A10/A11 kontrolleri).',
   '[{"title":"Görsel","detail":"En az 3 görsel","required":true},{"title":"Açıklama","detail":"En az 120 karakter","required":true},{"title":"Ölçüler","detail":"Genişlik, derinlik, yükseklik; her biri 10 m altında","required":true},{"title":"Materyal","detail":"En az bir materyal","required":true},{"title":"Kategori","detail":"En alt seviye kategori","required":true},{"title":"Yerleşim","detail":"Kategori kuralındaki anchor türlerinden biri","required":true},{"title":"3D model","detail":"GLB, en fazla 50 MB, ölçü farkı yüzde 35 içinde","required":false}]',
   CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('01a10300-0000-7000-8000-000000000013', '01a10300-0000-7000-8000-000000000003', '1.0', 'ACTIVE',
   'Yorum ve vendor cevaplarında kabul edilmeyen içerik (A06/A07/A21 gerekçe kategorileri).',
   '[{"title":"Yanıltıcı içerik","detail":"Ürünle ilgili gerçeğe aykırı bilgi","required":true},{"title":"Spam","detail":"Tekrar eden veya reklam amaçlı içerik","required":true},{"title":"Taciz / uygunsuz dil","detail":"Kişilere yönelik saldırgan ifade","required":true},{"title":"Kişisel veri","detail":"Telefon, adres veya kimlik bilgisi","required":true},{"title":"Konu dışı","detail":"Ürün veya mağazayla ilgisiz içerik","required":true}]',
   CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('01a10300-0000-7000-8000-000000000014', '01a10300-0000-7000-8000-000000000004', '1.0', 'ACTIVE',
   'Hesap kararlarına itiraz (V30).',
   '[{"title":"Süre","detail":"Karardan sonra 30 gün içinde","required":true},{"title":"Belge","detail":"PDF, JPG veya PNG; en fazla 5 dosya, her biri 5 MB","required":false},{"title":"Tek açık itiraz","detail":"Aynı anda bir itiraz incelenir","required":true}]',
   CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
