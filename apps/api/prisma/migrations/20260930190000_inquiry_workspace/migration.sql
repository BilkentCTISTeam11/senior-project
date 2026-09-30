-- AlterTable
ALTER TABLE "inquiry_threads" ADD COLUMN "number" INTEGER,
ADD COLUMN "routed_at" TIMESTAMP(3),
ADD COLUMN "vendor_note" TEXT;

-- Number the existing threads in creation order, then let new ones continue the sequence.
UPDATE "inquiry_threads" t SET "number" = s.rn
FROM (SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS rn FROM "inquiry_threads") s
WHERE t."id" = s."id";

CREATE SEQUENCE "inquiry_threads_number_seq" OWNED BY "inquiry_threads"."number";
SELECT setval('"inquiry_threads_number_seq"', COALESCE((SELECT MAX("number") FROM "inquiry_threads"), 0) + 1, false);
ALTER TABLE "inquiry_threads" ALTER COLUMN "number" SET DEFAULT nextval('"inquiry_threads_number_seq"'::regclass);
ALTER TABLE "inquiry_threads" ALTER COLUMN "number" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "inquiry_threads_number_key" ON "inquiry_threads"("number");
