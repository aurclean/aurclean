/**
 * Measurement units for services and order lines (client- and server-safe).
 * Stored as a short code; anything that is not a known code is a firm's own
 * custom unit and is shown exactly as typed.
 */
export interface UnitDef {
  code: string;
  /** Short form printed on bills and in tables. */
  label: string;
  name: string;
  /** Smallest quantity step; whole-number units use 1. */
  step: number;
  /**
   * Physical pieces (garment tags) one unit stands for. Null for measured
   * units - 4.5 kg says nothing about how many garments to tag, so staff enter it.
   */
  pieces: number | null;
}

export const UNITS: UnitDef[] = [
  { code: "PCS", label: "Pcs", name: "Pieces", step: 1, pieces: 1 },
  { code: "KG", label: "Kg", name: "Kilograms", step: 0.001, pieces: null },
  { code: "G", label: "g", name: "Grams", step: 1, pieces: null },
  { code: "L", label: "L", name: "Litres", step: 0.001, pieces: null },
  { code: "ML", label: "ml", name: "Millilitres", step: 1, pieces: null },
  { code: "M", label: "m", name: "Metres", step: 0.001, pieces: null },
  { code: "SQFT", label: "Sq. Ft.", name: "Square feet", step: 0.001, pieces: null },
  { code: "SET", label: "Set", name: "Sets", step: 1, pieces: 1 },
  { code: "PAIR", label: "Pair", name: "Pairs", step: 1, pieces: 1 },
  { code: "DOZEN", label: "Dozen", name: "Dozens", step: 0.5, pieces: 12 },
];

/** A fixed charge: always quantity 1. Kept for services priced as a flat rate. */
export const FLAT_UNIT = "FLAT";

const BY_CODE = new Map(UNITS.map((unit) => [unit.code, unit]));

export const isKnownUnit = (code: string) => BY_CODE.has(code) || code === FLAT_UNIT;

export function unitDef(code: string): UnitDef {
  return (
    BY_CODE.get(code) ??
    (code === FLAT_UNIT
      ? { code, label: "Flat", name: "Flat rate", step: 1, pieces: null }
      : { code, label: code, name: code, step: 0.001, pieces: null })
  );
}

export const unitLabel = (code: string | null | undefined) => (code ? unitDef(code).label : "");

/** Quantities print without padding zeros: 3, 4.5, 0.25. */
export function formatQuantity(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** Tags to print for a quantity, or null when staff must say how many pieces there are. */
export function piecesFor(code: string, quantity: number): number | null {
  const { pieces } = unitDef(code);
  return pieces === null ? null : Math.max(1, Math.round(quantity * pieces));
}

/** Why a quantity is not acceptable for a unit, or null when it is fine. */
export function quantityProblem(code: string, quantity: number): string | null {
  const { step, label } = unitDef(code);
  if (!Number.isFinite(quantity) || quantity <= 0) return "Enter a quantity greater than zero";
  const steps = quantity / step;
  if (Math.abs(steps - Math.round(steps)) > 1e-6) {
    return step === 1 ? `${label} must be a whole number` : `${label} can go in steps of ${step}`;
  }
  return null;
}

/** The legacy pricing mode kept in step for rate cards and older screens. */
export function pricingModeFor(unit: string): "PER_PIECE" | "PER_KG" | "FLAT" {
  return unit === "KG" ? "PER_KG" : unit === FLAT_UNIT ? "FLAT" : "PER_PIECE";
}

/** Weight in kilograms carried by a line, for the order's total weight. */
export function weightKgFor(unit: string, quantity: number): number {
  return unit === "KG" ? quantity : unit === "G" ? quantity / 1000 : 0;
}
