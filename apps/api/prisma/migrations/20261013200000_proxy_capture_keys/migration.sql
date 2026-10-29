ALTER TABLE "proxy_mesh_templates" ADD COLUMN "capture_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
