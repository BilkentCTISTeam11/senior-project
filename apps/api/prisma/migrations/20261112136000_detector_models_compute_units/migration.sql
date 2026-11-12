-- M9-1g: per-model Core ML compute units. Additive: one nullable column; existing rows keep NULL (= the phone's default, `all`).
-- A sidecar value cannot stand in: the register CLI stores no free-form contract, and the verified model package must not be re-exported.
ALTER TABLE "detector_models" ADD COLUMN "compute_units" TEXT;
ALTER TABLE "detector_models" ADD CONSTRAINT "detector_models_compute_units_values"
  CHECK ("compute_units" IS NULL OR "compute_units" IN ('all', 'cpuAndGPU', 'cpuOnly', 'cpuAndNeuralEngine'));
