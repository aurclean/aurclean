/**
 * Item master import for the Marnemi Katte and Falneer branches.
 *
 * Insert-only: it never deletes or overwrites a record, so it is safe on a live
 * database and safe to re-run. Do not confuse it with prisma/seed.ts, which
 * clears transactional data.
 *
 *   npm run db:seed-items                 dry run (rolled back)
 *   npm run db:seed-items -- --apply      write
 *   --firm=CODE           firm to import into (default FALNIR)
 *   --no-opening-stock    create consumables without opening quantities
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

import { Prisma, PrismaClient } from "../src/generated/prisma/client";
import type {
  InventoryCategory,
  ProcessingStage,
  TrackingCategory,
} from "../src/generated/prisma/enums";

interface Item {
  itemCode: string;
  name: string;
  service: string;
  garment: string;
  category: string;
  trackingCategory: TrackingCategory;
  price: number;
  onlinePrice: number | null;
}

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const OPENING_STOCK = !argv.includes("--no-opening-stock");
const FIRM_CODE = argv.find((a) => a.startsWith("--firm="))?.slice(7) ?? "FALNIR";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");
const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 60000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool as any) });

const { items } = JSON.parse(
  readFileSync(path.join(__dirname, "data", "laundry-items.json"), "utf-8"),
) as { items: Item[] };

const BRANCHES = [
  { code: "MNK", name: "Marnemi Katte", match: /marn[ae]mi/i },
  { code: "FLN", name: "Falneer", match: /falne+r|falnir/i },
];

// SAC codes are for GST reference; the app charges the firm-wide gst_rate setting.
const DRY = ["WASHING", "DRYING", "IRONING", "PACKING"] as ProcessingStage[];
const WET = ["WASHING", "DRYING", "PACKING"] as ProcessingStage[];
const PRESS = ["IRONING", "PACKING"] as ProcessingStage[];
const SERVICES: Record<string, { name: string; stages: ProcessingStage[]; hours: number; sac?: string }> = {
  "DRY-CLEAN": { name: "Dry Cleaning", stages: DRY, hours: 72, sac: "999712" },
  "IRON-ONLY": { name: "Steam Ironing", stages: PRESS, hours: 24, sac: "999714" },
  WASH: { name: "Wash", stages: WET, hours: 48, sac: "999713" },
  "WASH-FOLD": { name: "Wash & Fold", stages: WET, hours: 48, sac: "999713" },
  "WASH-PRESS": { name: "Wash & Press", stages: DRY, hours: 48, sac: "999713" },
  "DRY-WASH": { name: "Dry Wash", stages: DRY, hours: 72, sac: "999712" },
  ORGANIC: { name: "Organic Wash", stages: WET, hours: 72, sac: "999713" },
  STAIN: { name: "Stain Removal", stages: DRY, hours: 72, sac: "999713" },
  DYEING: { name: "Dyeing", stages: DRY, hours: 96, sac: "999715" },
  REPAIR: { name: "Repair", stages: ["PACKING"], hours: 96 },
  GENERAL: { name: "Standard Service", stages: ["PACKING"], hours: 48 },
};

/** The data file calls steam pressing STEAM; the app's existing code is IRON-ONLY. */
function serviceFor(code: string) {
  const express = code.endsWith("-EXP");
  const stem = express ? code.slice(0, -4) : code;
  const base = stem === "STEAM" ? "IRON-ONLY" : stem;
  const def = SERVICES[base];
  if (!def) throw new Error(`Unknown service code ${code}`);
  return express
    ? { ...def, code: `${base}-EXP`, name: `${def.name} Express`, hours: 24 }
    : { ...def, code: base };
}

const key = (text: string) =>
  text.toLowerCase().replace(/[*×]/g, "x").replace(/[^a-z0-9]+/g, "");

const CONSUMABLES: [string, string, InventoryCategory, string, number, number, number, number][] = [
  // sku, name, category, unit, min level, cost ₹, opening MNK, opening FLN
  ["DET-001", "Industrial Detergent Powder", "DETERGENT", "kg", 25, 120, 75, 60],
  ["DET-002", "Liquid Detergent Concentrate", "DETERGENT", "L", 20, 210, 60, 45],
  ["BLC-001", "Oxygen Bleach", "BLEACH", "L", 10, 180, 30, 25],
  ["SOF-001", "Fabric Softener — Lavender", "FABRIC_SOFTENER", "L", 15, 160, 40, 35],
  ["STN-001", "Enzyme Stain Remover", "STAIN_REMOVER", "L", 8, 340, 20, 16],
  ["STN-002", "Oil & Grease Spotter", "STAIN_REMOVER", "L", 5, 420, 12, 10],
  ["CHM-001", "Perchloroethylene (Dry Clean)", "CHEMICAL", "L", 20, 480, 60, 50],
  ["CHM-002", "Starch Liquid", "CHEMICAL", "L", 10, 90, 30, 24],
  ["CHM-003", "Shoe & Leather Cleaner", "CHEMICAL", "L", 3, 650, 8, 6],
  ["PKG-001", "Poly Garment Cover — Large", "PACKAGING", "pcs", 300, 4, 900, 700],
  ["PKG-002", "Kraft Paper Bag", "PACKAGING", "pcs", 150, 9, 450, 350],
  ["PKG-003", "Poly Roll (Household Items)", "PACKAGING", "roll", 3, 380, 8, 6],
  ["HNG-001", "Wire Hanger", "HANGER", "pcs", 250, 6, 700, 550],
  ["HNG-002", "Wooden Suit Hanger", "HANGER", "pcs", 50, 48, 120, 100],
  ["COV-001", "Suit Cover", "COVER", "pcs", 60, 22, 180, 140],
  ["TAG-001", "Garment Tag Roll", "TAG", "roll", 8, 260, 20, 16],
  ["TAG-002", "Safety Pins (pack)", "TAG", "pack", 10, 35, 30, 25],
  ["LBL-001", "Barcode Label Sheet", "LABEL", "sheet", 25, 35, 100, 80],
];

async function importAll(db: Prisma.TransactionClient) {
  const firm = await db.firm.findUnique({ where: { code: FIRM_CODE } });
  if (!firm) {
    const codes = (await db.firm.findMany({ select: { code: true } })).map((f) => f.code);
    throw new Error(`No firm with code ${FIRM_CODE}. Available: ${codes.join(", ") || "none"}`);
  }
  const firmId = firm.id;

  // Both branches must share one catalogue, so they cannot sit in separate firms.
  const stray = (await db.firm.findMany({ where: { id: { not: firmId } } })).filter((f) =>
    /marn[ae]mi/i.test(f.name),
  );
  if (stray.length) {
    throw new Error(`"${stray[0].name}" exists as a separate firm (${stray[0].code}); resolve that first.`);
  }

  // Branches: reuse by name, otherwise create.
  const existingBranches = await db.branch.findMany({ where: { firmId } });
  const branches = [];
  for (const def of BRANCHES) {
    let branch = existingBranches.find((b) => def.match.test(b.name));
    const created = !branch;
    branch ??= await db.branch.create({
      data: { firmId, code: def.code, name: def.name, city: "Mangaluru", state: "Karnataka" },
    });
    branches.push({ ...branch, key: def.code, created });
  }

  // Services. Only a per-piece service can carry these per-piece rates.
  const existingServices = await db.service.findMany({ where: { firmId } });
  const serviceId = new Map<string, string>();
  let newServices = 0;
  for (const code of new Set(items.map((i) => i.service))) {
    const def = serviceFor(code);
    let match = existingServices.find((s) => s.code === def.code || key(s.name) === key(def.name));
    let { code: newCode, name } = def;
    if (match && match.pricingMode !== "PER_PIECE") {
      newCode = `PC-${def.code}`;
      name = `${def.name} (per piece)`;
      match = existingServices.find((s) => s.code === newCode);
    }
    if (!match) {
      match = await db.service.create({
        data: {
          firmId,
          code: newCode,
          name,
          pricingMode: "PER_PIECE",
          basePrice: 0,
          turnaroundHours: def.hours,
          stages: def.stages,
          description: def.sac ? `SAC ${def.sac}` : null,
        },
      });
      newServices += 1;
    }
    serviceId.set(code, match.id);
  }

  // Garment types (the shared article master).
  const existingTypes = await db.garmentType.findMany({ where: { firmId } });
  const typeByKey = new Map(existingTypes.map((t) => [key(t.name), t.id]));
  const codes = new Set(existingTypes.map((t) => t.code));
  const newTypes: Prisma.GarmentTypeCreateManyInput[] = [];
  for (const item of items) {
    if (typeByKey.has(key(item.garment)) || newTypes.some((t) => key(t.name) === key(item.garment))) continue;
    const stem = item.garment.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "ITEM";
    let code = stem.slice(0, 20);
    for (let n = 2; codes.has(code); n += 1) code = `${stem.slice(0, 19 - String(n).length)}-${n}`;
    codes.add(code);
    newTypes.push({ firmId, code, name: item.garment, category: item.category, trackingCategory: item.trackingCategory });
  }
  for (const type of await db.garmentType.createManyAndReturn({ data: newTypes })) {
    typeByKey.set(key(type.name), type.id);
  }

  // Firm-wide rates: add missing ones; an existing price always wins.
  const pair = (s: string, g: string) => `${s}:${g}`;
  const loadRates = () => db.serviceRate.findMany({ where: { service: { firmId } } });
  const before = new Map((await loadRates()).map((r) => [pair(r.serviceId, r.garmentTypeId), r]));
  const wanted = items.map((item) => ({
    item,
    serviceId: serviceId.get(item.service)!,
    garmentTypeId: typeByKey.get(key(item.garment))!,
  }));
  if (new Set(wanted.map((w) => pair(w.serviceId, w.garmentTypeId))).size !== items.length) {
    throw new Error("Two item rows resolve to the same service and garment");
  }
  const newRates = wanted.filter((w) => !before.has(pair(w.serviceId, w.garmentTypeId)));
  await db.serviceRate.createMany({
    data: newRates.map(({ item, serviceId, garmentTypeId }) => ({
      serviceId,
      garmentTypeId,
      price: item.price,
      onlinePrice: item.onlinePrice,
      itemCode: item.itemCode,
    })),
  });
  const conflicts = wanted.flatMap((w) => {
    const current = before.get(pair(w.serviceId, w.garmentTypeId));
    return current && Number(current.price) !== w.item.price
      ? [`${w.item.name}: kept ₹${Number(current.price)}, sheet says ₹${w.item.price}`]
      : [];
  });

  // Branch menus. price stays null, so a branch follows the firm rate until overridden.
  const after = new Map((await loadRates()).map((r) => [pair(r.serviceId, r.garmentTypeId), r.id]));
  const rateIds = wanted.map((w) => after.get(pair(w.serviceId, w.garmentTypeId))!);
  const menu = await db.branchServiceRate.createMany({
    data: branches.flatMap((b) => rateIds.map((serviceRateId) => ({ branchId: b.id, serviceRateId }))),
    skipDuplicates: true,
  });

  // GST: the app applies one firm-wide rate; set it only if the firm has none.
  const gst = await db.setting.upsert({
    where: { firmId_key: { firmId, key: "gst_rate" } },
    create: { firmId, key: "gst_rate", value: "18", category: "billing" },
    update: {},
  });

  // Consumables, stocked per branch. Existing items and stock levels are untouched.
  let newSupplies = 0;
  let newStocks = 0;
  for (const [sku, name, category, unit, minStockLevel, costPrice, ...opening] of CONSUMABLES) {
    let supply = await db.inventoryItem.findUnique({ where: { firmId_sku: { firmId, sku } } });
    if (!supply) {
      supply = await db.inventoryItem.create({
        data: { firmId, sku, name, category, unit, minStockLevel, costPrice },
      });
      newSupplies += 1;
    }
    for (const [index, branch] of branches.entries()) {
      const where = { itemId_branchId: { itemId: supply.id, branchId: branch.id } };
      if (await db.inventoryStock.findUnique({ where })) continue;
      const quantity = OPENING_STOCK ? opening[index] : 0;
      await db.inventoryStock.create({ data: { itemId: supply.id, branchId: branch.id, quantity } });
      newStocks += 1;
      if (quantity > 0) {
        await db.inventoryTransaction.create({
          data: {
            itemId: supply.id,
            branchId: branch.id,
            type: "STOCK_IN",
            quantity,
            balanceAfter: quantity,
            unitCost: Number(supply.costPrice),
            reference: "Opening stock (estimate)",
            notes: "Seeded estimate; correct after a physical count",
          },
        });
      }
    }
  }

  console.log(`\nFirm: ${firm.name} (${firm.code})   GST rate in settings: ${gst.value}%`);
  console.log(`Item master: ${items.length} priced items`);
  console.log(`Created: ${newServices} services, ${newTypes.length} garment types, ${newRates.length} rates, ${menu.count} branch menu entries, ${newSupplies} consumables, ${newStocks} stock rows`);
  console.log("\nPer branch:");
  for (const branch of branches) {
    const scope = { branchId: branch.id, serviceRateId: { in: rateIds } };
    console.table({
      [`${branch.name} (${branch.code}, ${branch.created ? "new" : "existing"})`]: {
        onMenu: await db.branchServiceRate.count({ where: { ...scope, isAvailable: true } }),
        switchedOff: await db.branchServiceRate.count({ where: { ...scope, isAvailable: false } }),
        ownPrice: await db.branchServiceRate.count({ where: { ...scope, price: { not: null } } }),
        stockRows: await db.inventoryStock.count({ where: { branchId: branch.id } }),
      },
    });
  }
  if (conflicts.length) {
    console.log(`\n${conflicts.length} rate(s) already existed at a different price and were left alone:`);
    for (const line of conflicts) console.log(`  ${line}`);
  }
}

class DryRun extends Error {}

async function main() {
  console.log(`${APPLY ? "APPLYING to" : "Dry run against"} ${new URL(connectionString!).host}`);
  try {
    await prisma.$transaction(
      async (tx) => {
        await importAll(tx);
        if (!APPLY) throw new DryRun();
      },
      { maxWait: 60000, timeout: 600000 },
    );
    console.log("\nCommitted.");
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
    console.log("\nDry run: nothing was saved. Re-run with --apply to write.");
  }
}

main()
  .catch((error) => {
    console.error("\nImport failed, nothing was saved:", error.message ?? error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
