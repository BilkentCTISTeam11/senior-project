-- CV2-05b-2. Additive provenance only: existing application rows are untouched.
CREATE TABLE catalog_import_batches (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('SEED','DEACTIVATE','REACTIVATE')),
 status TEXT NOT NULL CHECK(status IN ('APPLIED','ROLLED_BACK')), profile TEXT NOT NULL,
 tool_commit TEXT NOT NULL, plan_sha256 TEXT NOT NULL, upload_plan_sha256 TEXT NOT NULL,
 manifests_sha256 TEXT NOT NULL, registry_sha256 TEXT NOT NULL, report_sha256 TEXT NOT NULL,
 selection_sha256 TEXT NOT NULL, metadata_sha256 TEXT, counts JSONB NOT NULL,
 ref_batch_id TEXT REFERENCES catalog_import_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), rolled_back_at TIMESTAMPTZ
);
CREATE TABLE catalog_import_vendors (
 id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES catalog_import_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 slug TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 vendor_profile_id TEXT NOT NULL UNIQUE REFERENCES vendor_profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE catalog_source_products (
 id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES catalog_import_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('abo','renoda-fixture','renoda-sam3d')),
 product_key TEXT NOT NULL, family_original_key TEXT,
 product_id TEXT NOT NULL UNIQUE REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 UNIQUE(source,product_key), CHECK(product_key ~ ('^' || source || ':family:[a-f0-9]{32}$'))
);
CREATE TABLE catalog_source_models (
 id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES catalog_import_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 source_product_id TEXT NOT NULL REFERENCES catalog_source_products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 model_key TEXT NOT NULL UNIQUE, upstream_item_id TEXT, asset_id TEXT NOT NULL UNIQUE REFERENCES assets_3d(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 category_slug TEXT NOT NULL, mount TEXT NOT NULL CHECK(mount IN ('floor','wall','ceiling','surface')),
 record_sha256 TEXT NOT NULL CHECK(record_sha256 ~ '^[a-f0-9]{64}$'), private_name TEXT,
 licence JSONB NOT NULL, attribution TEXT NOT NULL, licence_id TEXT NOT NULL, licence_url TEXT NOT NULL,
 author TEXT NOT NULL, changes TEXT NOT NULL, photo_provenance JSONB, scale_evidence TEXT NOT NULL, derivation JSONB NOT NULL
);
CREATE TABLE catalog_source_images (
 id TEXT PRIMARY KEY, source_model_id TEXT NOT NULL REFERENCES catalog_source_models(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 sha256 TEXT NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), role TEXT NOT NULL,
 product_image_id TEXT NOT NULL UNIQUE REFERENCES product_images(id) ON DELETE CASCADE ON UPDATE CASCADE,
 licence JSONB NOT NULL, author TEXT NOT NULL, source_url TEXT NOT NULL, changes TEXT NOT NULL,
 UNIQUE(source_model_id,sha256)
);
CREATE INDEX catalog_source_products_batch_idx ON catalog_source_products(batch_id);
CREATE INDEX catalog_source_models_batch_idx ON catalog_source_models(batch_id);
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_plan_sha256_check CHECK (plan_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_upload_plan_sha256_check CHECK (upload_plan_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_manifests_sha256_check CHECK (manifests_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_registry_sha256_check CHECK (registry_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_report_sha256_check CHECK (report_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_selection_sha256_check CHECK (selection_sha256 ~ '^[a-f0-9]{64}$');
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_metadata_sha256_check CHECK (metadata_sha256 ~ '^[a-f0-9]{64}$');
