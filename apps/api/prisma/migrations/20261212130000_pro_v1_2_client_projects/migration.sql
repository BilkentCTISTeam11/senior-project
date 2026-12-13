-- PRO-V1-2 (docs/tasks/pro/PRO-V1-2-client-projects.md): clients, client projects, the homes linked to a project and the
-- project's read-only share links. Expand only: one enum and four new tables; no existing table or column changes, so the
-- previous API image keeps working. Rollback: prisma/rollbacks/20261212130000_pro_v1_2_client_projects.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('ACTIVE', 'ON_HOLD', 'COMPLETED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "clients" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id"),
    -- The DTO limits, held by the database too (KVKK minimum: short contact fields only).
    CONSTRAINT "clients_name_check" CHECK (char_length("name") BETWEEN 1 AND 120),
    CONSTRAINT "clients_email_check" CHECK (char_length("email") <= 254),
    CONSTRAINT "clients_phone_check" CHECK (char_length("phone") <= 40),
    CONSTRAINT "clients_note_check" CHECK (char_length("note") <= 1000)
);

-- CreateTable
CREATE TABLE "projects" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "client_id" TEXT,
    "name" TEXT NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE',
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "projects_name_check" CHECK (char_length("name") BETWEEN 1 AND 120),
    CONSTRAINT "projects_note_check" CHECK (char_length("note") <= 2000)
);

-- CreateTable
CREATE TABLE "project_homes" (
    "project_id" TEXT NOT NULL,
    "home_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_homes_pkey" PRIMARY KEY ("project_id","home_id")
);

-- CreateTable
CREATE TABLE "project_shares" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "project_shares_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "clients_user_id_name_idx" ON "clients"("user_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "clients_id_user_id_key" ON "clients"("id", "user_id");

-- CreateIndex
CREATE INDEX "projects_user_id_updated_at_idx" ON "projects"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "projects_client_id_idx" ON "projects"("client_id");

-- CreateIndex: a home is in at most one project.
CREATE UNIQUE INDEX "project_homes_home_id_key" ON "project_homes"("home_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_shares_token_hash_key" ON "project_shares"("token_hash");

-- CreateIndex
CREATE INDEX "project_shares_project_id_idx" ON "project_shares"("project_id");

-- CreateIndex
CREATE INDEX "project_shares_created_by_id_idx" ON "project_shares"("created_by_id");

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: a project's client is always its owner's (MATCH SIMPLE: no client when client_id is NULL). NO ACTION is checked at
-- the end of the statement, so a client in use cannot be deleted while the account cascade still removes both.
ALTER TABLE "projects" ADD CONSTRAINT "projects_client_id_user_id_fkey" FOREIGN KEY ("client_id", "user_id") REFERENCES "clients"("id", "user_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_homes" ADD CONSTRAINT "project_homes_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_homes" ADD CONSTRAINT "project_homes_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "homes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_shares" ADD CONSTRAINT "project_shares_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_shares" ADD CONSTRAINT "project_shares_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

