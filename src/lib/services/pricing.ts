import "server-only";
import { prisma } from "@/lib/prisma";
import { BusinessRuleError } from "@/lib/action-result";
import { lineAmount, num } from "@/lib/money";
import { FLAT_UNIT, pricingModeFor } from "@/lib/units";
import type { PricingMode } from "@/generated/prisma/enums";

export interface PriceRequest {
  /** The caller's own firm: another firm's service or rate card is never priced. */
  firmId: string;
  serviceId: string;
  garmentTypeId: string;
  /** In the service's own unit. */
  quantity: number;
  b2bAccountId?: string | null;
}

export interface ResolvedPrice {
  pricingMode: PricingMode;
  unit: string;
  /** The quantity the rate is multiplied by (always 1 for a flat charge). */
  billedQuantity: number;
  unitPrice: number;
  lineTotal: number;
  source: "B2B_RATE_CARD" | "SERVICE_RATE" | "SERVICE_BASE";
}

/**
 * Price resolution order:
 *   1. an active B2B rate card on the customer's contract
 *   2. the service × garment-type rate
 *   3. the service's base price
 * The line total is always rate x quantity, in whichever unit the service is
 * sold in. A corporate rate card may switch a service between pieces and kilos.
 */
export async function resolvePrice(input: PriceRequest): Promise<ResolvedPrice> {
  const service = await prisma.service.findFirst({
    where: { id: input.serviceId, firmId: input.firmId },
    select: { id: true, unit: true, basePrice: true },
  });

  if (!service) throw new BusinessRuleError("One of the selected services no longer exists");

  const priced = (unit: string, unitPrice: number, source: ResolvedPrice["source"]): ResolvedPrice => {
    const billedQuantity = unit === FLAT_UNIT ? 1 : input.quantity;
    return {
      pricingMode: pricingModeFor(unit),
      unit,
      billedQuantity,
      unitPrice,
      lineTotal: lineAmount(unitPrice, billedQuantity),
      source,
    };
  };

  if (input.b2bAccountId) {
    const now = new Date();
    const rateCard = await prisma.b2BRateCard.findFirst({
      where: {
        serviceId: input.serviceId,
        contract: {
          accountId: input.b2bAccountId,
          account: { firmId: input.firmId },
          status: "ACTIVE",
          startDate: { lte: now },
          OR: [{ endDate: null }, { endDate: { gte: now } }],
        },
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }],
        AND: [
          {
            OR: [
              { garmentTypeId: input.garmentTypeId },
              { garmentTypeId: null },
            ],
          },
        ],
      },
      // A garment-specific card beats a service-wide one.
      orderBy: [{ garmentTypeId: "desc" }, { effectiveFrom: "desc" }],
    });

    if (rateCard) {
      const unit =
        rateCard.pricingMode === "PER_KG"
          ? "KG"
          : rateCard.pricingMode === "FLAT"
            ? FLAT_UNIT
            : service.unit === "KG" || service.unit === FLAT_UNIT
              ? "PCS"
              : service.unit;
      return priced(unit, num(rateCard.rate), "B2B_RATE_CARD");
    }
  }

  const serviceRate = await prisma.serviceRate.findUnique({
    where: {
      serviceId_garmentTypeId: {
        serviceId: input.serviceId,
        garmentTypeId: input.garmentTypeId,
      },
    },
  });

  return serviceRate
    ? priced(service.unit, num(serviceRate.price), "SERVICE_RATE")
    : priced(service.unit, num(service.basePrice), "SERVICE_BASE");
}

/** Batch price resolution for a whole order form. */
export async function resolvePrices(
  items: PriceRequest[],
): Promise<ResolvedPrice[]> {
  return Promise.all(items.map(resolvePrice));
}
