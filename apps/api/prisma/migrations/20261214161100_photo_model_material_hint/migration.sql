-- OC-21 B: the vendor's material hint of a photo model run, given at the start ("build my model", body `hint`).
--
-- Back-compatible: nullable, no default; code from before this migration never names it (an INSERT without it gets NULL),
-- so the migration is applied BEFORE the code that reads and writes it. One line of at most 200 characters (the API cleans
-- it as a correction sentence; the CHECK is the backstop).
ALTER TABLE "photo_model_runs" ADD COLUMN "material_hint" TEXT
    CONSTRAINT "photo_model_runs_material_hint_check" CHECK ("material_hint" IS NULL OR (char_length("material_hint") BETWEEN 1 AND 200 AND "material_hint" !~ '[\r\n]'));
