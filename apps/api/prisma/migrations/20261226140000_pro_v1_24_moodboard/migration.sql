-- PRO-V1-24 (docs/tasks/pro/PRO-V1-24-moodboard.md): the moodboard of a client project. Expand only: one enum, one new table, and a
-- presentation may have no design set (null; written by PR 4 of the task only). The previous API image keeps working: it writes a value.
-- Rollback: prisma/rollbacks/20261226140000_pro_v1_24_moodboard.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateEnum
CREATE TYPE "MoodboardItemKind" AS ENUM ('PRODUCT', 'EXTERNAL', 'PHOTO', 'COLOR', 'NOTE');

-- AlterTable
ALTER TABLE "project_presentations" ALTER COLUMN "home_design_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "moodboard_items" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "kind" "MoodboardItemKind" NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "client_visible" BOOLEAN NOT NULL,
    "text" TEXT,
    "product_id" TEXT,
    "product_name" TEXT,
    "variant_id" TEXT,
    "variant_name" TEXT,
    "external_product_id" TEXT,
    "color_hex" TEXT,
    "photo_key" TEXT,
    "photo_width" INTEGER,
    "photo_height" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "moodboard_items_pkey" PRIMARY KEY ("id"),
    -- What a kind may hold. A product may be gone from the catalogue: its id is null then, and its name stays.
    CONSTRAINT "moodboard_items_product_check" CHECK (
        CASE WHEN "kind" = 'PRODUCT' THEN "product_name" IS NOT NULL
             ELSE "product_id" IS NULL AND "product_name" IS NULL AND "variant_id" IS NULL END
        AND ("variant_id" IS NULL) = ("variant_name" IS NULL)
    ),
    CONSTRAINT "moodboard_items_external_check" CHECK (("kind" = 'EXTERNAL') = ("external_product_id" IS NOT NULL)),
    CONSTRAINT "moodboard_items_color_check" CHECK (("kind" = 'COLOR') = ("color_hex" IS NOT NULL) AND "color_hex" ~ '^#[0-9a-f]{6}$'),
    CONSTRAINT "moodboard_items_photo_check" CHECK (
        ("kind" = 'PHOTO') = ("photo_key" IS NOT NULL)
        AND ("photo_key" IS NULL) = ("photo_width" IS NULL) AND ("photo_key" IS NULL) = ("photo_height" IS NULL)
        AND "photo_width" > 0 AND "photo_height" > 0
    ),
    -- The limits of the forms: a caption, the name of a colour, a note.
    CONSTRAINT "moodboard_items_text_check" CHECK (
        CASE "kind"
            WHEN 'NOTE' THEN "text" IS NOT NULL AND char_length("text") BETWEEN 1 AND 500
            WHEN 'PHOTO' THEN "text" IS NULL OR char_length("text") BETWEEN 1 AND 120
            WHEN 'COLOR' THEN "text" IS NULL OR char_length("text") BETWEEN 1 AND 60
            ELSE "text" IS NULL
        END
    )
);

-- CreateIndex
CREATE INDEX "moodboard_items_project_id_sort_order_idx" ON "moodboard_items"("project_id", "sort_order");

-- CreateIndex
CREATE INDEX "moodboard_items_product_id_idx" ON "moodboard_items"("product_id");

-- CreateIndex
CREATE INDEX "moodboard_items_external_product_id_idx" ON "moodboard_items"("external_product_id");

-- AddForeignKey
ALTER TABLE "moodboard_items" ADD CONSTRAINT "moodboard_items_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moodboard_items" ADD CONSTRAINT "moodboard_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moodboard_items" ADD CONSTRAINT "moodboard_items_external_product_id_fkey" FOREIGN KEY ("external_product_id") REFERENCES "external_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
