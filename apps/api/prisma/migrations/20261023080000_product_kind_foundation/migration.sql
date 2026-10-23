-- Closed foundation only: no SURFACE row may persist until a reviewed admission migration
-- supplies the surface-aware contracts and all legacy consumer guards together.
CREATE TYPE "ProductKind" AS ENUM ('OBJECT', 'SURFACE');

-- A constant default preserves existing content, timestamps, versions and relations without UPDATE.
ALTER TABLE "products"
  ADD COLUMN "kind" "ProductKind" NOT NULL DEFAULT 'OBJECT',
  ADD CONSTRAINT "products_kind_admission" CHECK ("kind" = 'OBJECT'::"ProductKind");

CREATE FUNCTION "products_kind_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'Product kind cannot be changed'
      USING ERRCODE = '23514', CONSTRAINT = 'products_kind_immutable', TABLE = 'products';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "products_kind_immutable_trg"
  BEFORE UPDATE OF "kind" ON "products"
  FOR EACH ROW EXECUTE FUNCTION "products_kind_immutable"();
