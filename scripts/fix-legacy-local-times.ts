/**
 * One-off repair for due / pickup / delivery times TYPED INTO FORMS before the
 * timezone fix, on a server that ran in UTC (Vercel, most containers).
 *
 * "6:00 PM" typed at the counter was read as 6:00 PM UTC and stored 5h30m too
 * late. Times the system stamped itself (order placed, payments, activity) were
 * always right and are never touched. If your server ran in Indian time, the
 * stored values are already correct: do not run this.
 *
 *   npm run db:fix-legacy-times -- --before 2026-12-31T00:00            (preview)
 *   npm run db:fix-legacy-times -- --before 2026-12-31T00:00 --apply
 *
 * --before is when the fixed version went live, in shop time; only records
 * created earlier are changed. Run --apply once: a second run would shift again,
 * so it leaves a marker and refuses.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../src/generated/prisma/client";
import { BUSINESS_TIME_ZONE, formatDateTime, parseBusinessDate } from "../src/lib/dates";

const args = process.argv.slice(2);
const before = parseBusinessDate(args[args.indexOf("--before") + 1]);
const apply = args.includes("--apply");
if (!args.includes("--before") || !before) {
  console.error("Usage: npm run db:fix-legacy-times -- --before YYYY-MM-DDTHH:MM [--apply]");
  process.exit(1);
}
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const MARKER = "legacy_local_times_fixed_at";

/** What was typed is the stored instant's UTC clock reading; read it again as shop time. */
const corrected = (stored: Date) => parseBusinessDate(stored.toISOString().slice(0, 19))!;
/** Defaulted to "now" by the server rather than typed: already right. */
const stamped = (value: Date, createdAt: Date) => Math.abs(value.getTime() - createdAt.getTime()) < 60_000;

async function main() {
  if (await prisma.setting.findFirst({ where: { key: MARKER } })) {
    throw new Error("Already applied to this database - running it twice would shift times again");
  }
  const old = { createdAt: { lt: before! } };
  const [orders, pickups, deliveries] = await Promise.all([
    prisma.order.findMany({ where: old, select: { id: true, orderNumber: true, createdAt: true, expectedDeliveryAt: true } }),
    prisma.pickup.findMany({ where: old, select: { id: true, createdAt: true, scheduledAt: true } }),
    prisma.delivery.findMany({ where: old, select: { id: true, createdAt: true, scheduledAt: true } }),
  ]);
  const typedPickups = pickups.filter((row) => !stamped(row.scheduledAt, row.createdAt));
  const typedDeliveries = deliveries.filter((row) => !stamped(row.scheduledAt, row.createdAt));

  console.log(`Shop timezone ${BUSINESS_TIME_ZONE}. To correct: ${orders.length} order due times, ${typedPickups.length} pickups, ${typedDeliveries.length} deliveries.`);
  for (const row of orders.slice(0, 5)) {
    console.log(`  ${row.orderNumber}: ${formatDateTime(row.expectedDeliveryAt)}  ->  ${formatDateTime(corrected(row.expectedDeliveryAt))}`);
  }
  if (!apply) return console.log("Preview only. Check the times above, then add --apply.");

  await prisma.$transaction(
    async (tx) => {
      for (const row of orders) {
        const expectedDeliveryAt = corrected(row.expectedDeliveryAt);
        await tx.order.update({ where: { id: row.id }, data: { expectedDeliveryAt } });
        await tx.invoice.updateMany({ where: { orderId: row.id, dueAt: row.expectedDeliveryAt }, data: { dueAt: expectedDeliveryAt } });
      }
      for (const row of typedPickups) await tx.pickup.update({ where: { id: row.id }, data: { scheduledAt: corrected(row.scheduledAt) } });
      for (const row of typedDeliveries) await tx.delivery.update({ where: { id: row.id }, data: { scheduledAt: corrected(row.scheduledAt) } });
      const firms = await tx.firm.findMany({ select: { id: true } });
      await tx.setting.createMany({ data: firms.map((firm) => ({ firmId: firm.id, key: MARKER, value: new Date().toISOString(), category: "system" })) });
    },
    { timeout: 300_000 },
  );
  console.log("Applied.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
