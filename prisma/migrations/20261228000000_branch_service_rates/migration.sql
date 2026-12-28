-- Additive only: two nullable columns and one new table.
ALTER TABLE "service_rates" ADD COLUMN "itemCode" TEXT,
ADD COLUMN "onlinePrice" DECIMAL(12,2);

CREATE TABLE "branch_service_rates" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "serviceRateId" TEXT NOT NULL,
    "price" DECIMAL(12,2),
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "branch_service_rates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "branch_service_rates_branchId_serviceRateId_key" ON "branch_service_rates"("branchId", "serviceRateId");
CREATE INDEX "branch_service_rates_serviceRateId_idx" ON "branch_service_rates"("serviceRateId");

ALTER TABLE "branch_service_rates" ADD CONSTRAINT "branch_service_rates_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "branch_service_rates" ADD CONSTRAINT "branch_service_rates_serviceRateId_fkey" FOREIGN KEY ("serviceRateId") REFERENCES "service_rates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
