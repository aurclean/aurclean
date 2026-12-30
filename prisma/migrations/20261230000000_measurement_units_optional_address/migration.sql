-- Measurement units, optional pickup address, no GST added to new orders.
-- Additive: no existing price, total or tax figure is changed.

ALTER TABLE "services"      ADD COLUMN "unit" TEXT NOT NULL DEFAULT 'PCS';
UPDATE "services" SET "unit" = 'KG'   WHERE "pricingMode" = 'PER_KG';
UPDATE "services" SET "unit" = 'FLAT' WHERE "pricingMode" = 'FLAT';

ALTER TABLE "order_items"   ADD COLUMN "unit" TEXT NOT NULL DEFAULT 'PCS',
                            ADD COLUMN "billedQuantity" DECIMAL(12,3) NOT NULL DEFAULT 1;
-- Historical lines keep their own rate and total; this only records, explicitly,
-- the quantity those totals were already computed from.
UPDATE "order_items" SET "unit" = 'KG',   "billedQuantity" = "weightKg" WHERE "pricingMode" = 'PER_KG';
UPDATE "order_items" SET "unit" = 'FLAT', "billedQuantity" = 1          WHERE "pricingMode" = 'FLAT';
UPDATE "order_items" SET                  "billedQuantity" = "quantity" WHERE "pricingMode" = 'PER_PIECE';

ALTER TABLE "invoice_lines" ADD COLUMN "unit" TEXT;
UPDATE "invoice_lines" l SET "unit" = i."unit"
  FROM "order_items" i
 WHERE l."orderId" = i."orderId" AND l."unitPrice" = i."unitPrice"
   AND l."lineTotal" = i."lineTotal" AND l."quantity" = i."billedQuantity";

-- An unknown pickup address is NULL, never an empty or invented string.
ALTER TABLE "pickups" ALTER COLUMN "addressLine" DROP NOT NULL;
UPDATE "pickups" SET "addressLine" = NULL WHERE btrim("addressLine") = '';

-- New orders carry no GST. Stored tax on existing orders is left as it is.
ALTER TABLE "orders"   ALTER COLUMN "gstRate" SET DEFAULT 0;
ALTER TABLE "invoices" ALTER COLUMN "gstRate" SET DEFAULT 0;
