CREATE TABLE "commerce_shipments" (
  "order_id" TEXT NOT NULL PRIMARY KEY,
  "tracking_number" TEXT NOT NULL CHECK ("tracking_number" ~ '^[A-Za-z0-9][A-Za-z0-9 -]{2,63}$'),
  "request_key" TEXT NOT NULL CHECK ("request_key" ~ '^[A-Za-z0-9._:-]{16,128}$'),
  "fingerprint" TEXT NOT NULL CHECK ("fingerprint" ~ '^[a-f0-9]{64}$'),
  "shipped_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commerce_shipments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "commerce_shipment_photos" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "order_id" TEXT NOT NULL,
  "position" INTEGER NOT NULL CHECK ("position" BETWEEN 0 AND 2),
  "bytes" BYTEA NOT NULL CHECK (octet_length("bytes") BETWEEN 4 AND 524288 AND substring("bytes" FROM 1 FOR 3) = decode('ffd8ff', 'hex')),
  CONSTRAINT "commerce_shipment_photos_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_shipments" ("order_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "commerce_shipment_photos_order_id_position_key" ON "commerce_shipment_photos" ("order_id", "position");
