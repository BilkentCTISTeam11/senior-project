-- CreateTable
CREATE TABLE "design_shares" (
    "id" TEXT NOT NULL,
    "design_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "design_shares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "design_copy_invites" (
    "id" TEXT NOT NULL,
    "design_id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "used_by_id" TEXT,

    CONSTRAINT "design_copy_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "design_shares_token_hash_key" ON "design_shares"("token_hash");

-- CreateIndex
CREATE INDEX "design_shares_design_id_idx" ON "design_shares"("design_id");

-- CreateIndex
CREATE UNIQUE INDEX "design_copy_invites_code_hash_key" ON "design_copy_invites"("code_hash");

-- CreateIndex
CREATE INDEX "design_copy_invites_design_id_idx" ON "design_copy_invites"("design_id");

-- AddForeignKey
ALTER TABLE "design_shares" ADD CONSTRAINT "design_shares_design_id_fkey" FOREIGN KEY ("design_id") REFERENCES "designs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_shares" ADD CONSTRAINT "design_shares_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_copy_invites" ADD CONSTRAINT "design_copy_invites_design_id_fkey" FOREIGN KEY ("design_id") REFERENCES "designs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_copy_invites" ADD CONSTRAINT "design_copy_invites_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_copy_invites" ADD CONSTRAINT "design_copy_invites_used_by_id_fkey" FOREIGN KEY ("used_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
