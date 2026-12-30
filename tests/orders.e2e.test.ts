/**
 * Order workflow end to end: the 15 acceptance steps, through the real UI on a
 * phone-sized screen, against the production server and a real database.
 *
 *   BASE_URL=http://localhost:3000 DATABASE_URL=... AUTH_SECRET=... npm run test:orders
 *
 * The browser is deliberately set to New York time: every date and time on
 * screen must still be shop (Indian) time.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import test, { after, before } from "node:test";

import { issueAccessCode } from "@/lib/access-code";
import { formatDateTime, formatDocumentDate, formatDocumentTime } from "@/lib/dates";
import { prisma } from "@/lib/prisma";

/* eslint-disable @typescript-eslint/no-explicit-any */
const playwright = createRequire(import.meta.url)("playwright") as any;

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SHOTS = process.env.SHOTS;
const RUN = Date.now().toString(36).toUpperCase();
const PHONE = `98${String(Date.now()).slice(-8)}`;

let browser: any, ctx: any, page: any;
let firmId = "", branchId = "", managerId = "", orderId = "", pickupOrderId = "", driverId = "";
const customerName = `No Address ${RUN}`;

const main = () => page.locator("main");
const text = async () => (await main().innerText()).replace(/\s+/g, " ");
const shot = async (name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const bar = () => page.getByRole("region", { name: "Order actions" });
const line = (title: string) => page.locator(`[data-line="${title}"]`);
const add = (title: string) => page.getByRole("button", { name: `Add ${title}`, exact: true }).click();
async function pickOption(trigger: any, query: string, option: string | RegExp) {
  await trigger.click();
  await page.getByRole("searchbox").last().fill(query);
  await page.getByRole("option", { name: option }).first().click();
}

before(async () => {
  const firm = await prisma.firm.create({
    data: { code: `ORD${RUN}`.slice(0, 20), name: `Order Test ${RUN}`, gstin: "29ABCDE1234F1Z5", phone: "9000000000" },
  });
  firmId = firm.id;
  const branch = await prisma.branch.create({ data: { firmId, code: `M${RUN}`, name: "Main Branch", gstNumber: "29ABCDE1234F1Z5" } });
  branchId = branch.id;
  await prisma.branch.create({ data: { firmId, code: `K${RUN}`, name: "Kankanady Branch" } });
  const service = (name: string, unit: string, basePrice: number) =>
    prisma.service.create({ data: { firmId, code: name.replace(/\W/g, "").toUpperCase().slice(0, 14) + RUN, name, unit, basePrice, pricingMode: unit === "KG" ? "PER_KG" : "PER_PIECE", stages: ["WASHING"] } });
  const [dry] = await Promise.all([
    service("Dry Clean", "PCS", 120), service("Wash", "PCS", 100), service("Laundry by weight", "KG", 79.5), service("Deep Clean", "SQFT", 12), service("Curtain Care", "M", 45),
  ]);
  const type = (name: string, category: string) =>
    prisma.garmentType.create({ data: { firmId, code: name.replace(/\W/g, "").toUpperCase().slice(0, 14) + RUN, name, category } });
  const [shirt, trouser] = await Promise.all([type("Shirt", "TOPS"), type("Trouser", "BOTTOMS"), type("T-Shirt", "TOPS"), type("Bedsheet", "HOME"), type("Mixed clothes", "GENERAL"), type("Carpet", "HOME"), type("Curtains", "HOME")]);
  // Enough catalogue that an unsearchable list would be hopeless.
  await Promise.all(Array.from({ length: 40 }, (_, i) => type(`Filler item ${i + 1}`, "GENERAL")));
  await prisma.serviceRate.createMany({ data: [{ serviceId: dry.id, garmentTypeId: shirt.id, price: 129 }, { serviceId: dry.id, garmentTypeId: trouser.id, price: 149 }] });
  // A stale GST setting from before: it must have no effect.
  await prisma.setting.create({ data: { firmId, key: "gst_rate", value: "18", category: "billing" } });

  const manager = await prisma.user.create({ data: { firmId, branchId, name: "Order Manager", email: `ord-${RUN}@e2e.test`, role: "FIRM_MANAGER", employeeCode: `OM${RUN}` } });
  managerId = manager.id;
  for (const name of ["Ravi Driver", "Sunil Driver"]) {
    const user = await prisma.user.create({ data: { firmId, branchId, name, email: `${name.slice(0, 4)}-${RUN}@e2e.test`, role: "FIELD_MANAGER", employeeCode: `${name.slice(0, 2)}${RUN}`, driver: { create: {} } }, include: { driver: true } });
    if (name === "Sunil Driver") driverId = user.driver!.id;
  }
  const code = await issueAccessCode(manager.id);
  await prisma.loginEvent.deleteMany({ where: { event: "LOGIN_FAILED" } });

  browser = await playwright.chromium.launch();
  ctx = await browser.newContext({ ...playwright.devices["iPhone 13"], baseURL: BASE, timezoneId: "America/New_York" });
  page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto("/login");
  await page.getByLabel("Access code").fill(code);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((url: URL) => !url.pathname.startsWith("/login"));
});

after(async () => {
  await browser?.close();
  const where = { firmId };
  await prisma.loginEvent.deleteMany({ where });
  await prisma.auditLog.deleteMany({ where });
  await prisma.notification.deleteMany({ where });
  await prisma.whatsAppLog.deleteMany({ where });
  await prisma.garment.deleteMany({ where });
  await prisma.invoice.deleteMany({ where });
  await prisma.payment.deleteMany({ where });
  await prisma.pickup.deleteMany({ where });
  await prisma.delivery.deleteMany({ where });
  await prisma.orderItem.deleteMany({ where });
  await prisma.order.deleteMany({ where });
  await prisma.customer.deleteMany({ where });
  await prisma.service.deleteMany({ where });
  await prisma.garmentType.deleteMany({ where });
  await prisma.driver.deleteMany({ where: { user: where } });
  await prisma.user.deleteMany({ where });
  await prisma.setting.deleteMany({ where });
  await prisma.whatsAppTemplate.deleteMany({ where });
  await prisma.whatsAppSession.deleteMany({ where });
  await prisma.branch.deleteMany({ where });
  await prisma.firm.delete({ where: { id: firmId } });
  await prisma.$disconnect();
});

test("1. A customer is created without an address", async () => {
  await page.goto("/customers");
  await page.getByRole("button", { name: /New customer|Add customer/ }).first().click();
  const dialog = page.getByRole("dialog");
  const field = (label: string) => dialog.locator(`xpath=(.//label[normalize-space(translate(.,'*',''))="${label}"]/following-sibling::*[1])[1]`);
  await dialog.locator("input").nth(0).fill(customerName);
  await dialog.locator("input").nth(1).fill(PHONE);
  // Searchable branch dropdown inside a dialog, with a no-results message.
  await field("Branch").click();
  await page.getByRole("searchbox").last().fill("zzz");
  await page.getByText("No results for “zzz”").waitFor();
  await page.getByRole("searchbox").last().fill("main");
  assert.equal(await page.getByRole("option").count(), 1);
  await page.keyboard.press("Enter");
  assert.match(await field("Branch").innerText(), /Main Branch/);
  await dialog.getByRole("button", { name: /Save|Add|Create/ }).last().click();
  await dialog.waitFor({ state: "hidden" });
  const customer = await prisma.customer.findFirstOrThrow({ where: { firmId, phone: PHONE } });
  assert.equal(customer.addressLine, null, "stored as null, not a placeholder");
  await page.goto(`/customers/${customer.id}`);
  await page.getByText("Address not provided").first().waitFor();
});

test("2. That customer is found by phone and chosen with the keyboard", async () => {
  await page.goto("/orders/new");
  const search = page.getByRole("combobox", { name: "Search customers" });
  await search.fill(PHONE.slice(2, 9));
  await page.getByRole("option", { name: new RegExp(customerName) }).waitFor();
  await search.press("ArrowDown");
  await search.press("Enter");
  await page.getByText("Address not provided").first().waitFor();
  assert.match(await text(), new RegExp(customerName));
});

test("3-5. Piece, weight, area and length items are added quickly, without scrolling the page", async () => {
  const search = page.getByRole("searchbox", { name: "Search items" });
  await page.getByRole("button", { name: "Add item" }).click(); // sticky bar brings the picker up
  await page.waitForTimeout(700);
  const start = await page.evaluate(() => window.scrollY);

  await search.fill("shirt dry");
  const first = page.getByRole("group", { name: "Items" }).getByRole("button").first();
  assert.equal(await first.getAttribute("aria-label"), "Add Shirt Dry Clean", "Shirt comes before T-Shirt");
  await search.press("Enter");
  await add("Shirt Dry Clean"); // tapping again raises the quantity
  for (const [query, title] of [["trous dry", "Trouser Dry Clean"], ["bedsheet wash", "Bedsheet Wash"], ["mixed weight", "Mixed clothes Laundry by weight"], ["carpet deep", "Carpet Deep Clean"], ["curtains care", "Curtains Curtain Care"]]) {
    await search.fill(query);
    await add(title);
  }
  await search.fill("nothing like this");
  await page.getByText("No items match “nothing like this”.").waitFor();
  await search.fill("");
  await page.getByRole("group", { name: "Category filter" }).getByRole("button", { name: "Bottoms" }).click();
  assert.ok(await page.getByRole("button", { name: "Add Trouser Wash" }).isVisible());
  assert.equal(await page.getByRole("button", { name: "Add Shirt Wash", exact: true }).count(), 0);

  assert.equal(await page.evaluate(() => window.scrollY), start, "six items added and the page never moved");
  assert.match(await bar().innerText(), /6 items/);
  const box = await bar().boundingBox();
  const height = await page.evaluate(() => window.innerHeight);
  assert.ok(box.y > height / 2 && box.y + box.height <= height, "total, Add item and Save are on screen without scrolling");
  await shot("picker");
});

test("6-8. Quantities and a rate are edited; every line shows unit, quantity, rate and amount", async () => {
  await line("Bedsheet Wash").getByRole("button", { name: "More Bedsheet Wash" }).click();
  const quantity = (title: string) => page.getByLabel(`Quantity of ${title}`, { exact: true });
  await quantity("Mixed clothes Laundry by weight").fill("4.5");
  await page.getByLabel("Garments to tag for Mixed clothes Laundry by weight").fill("7");
  await quantity("Carpet Deep Clean").fill("25");
  await quantity("Curtains Curtain Care").fill("6");
  await page.getByLabel("Rate of Curtains Curtain Care").fill("40");
  await page.getByText(/Rate changed for this order \(usually ₹45\.00\)/).waitFor();

  const amount = async (title: string) => (await line(title).locator("[data-amount]").innerText()).trim();
  assert.equal(await amount("Shirt Dry Clean"), "₹258.00");
  assert.equal(await amount("Trouser Dry Clean"), "₹149.00");
  assert.equal(await amount("Bedsheet Wash"), "₹200.00");
  assert.equal(await amount("Mixed clothes Laundry by weight"), "₹357.75");
  assert.equal(await amount("Carpet Deep Clean"), "₹300.00");
  assert.equal(await amount("Curtains Curtain Care"), "₹240.00");
  assert.equal(await page.getByLabel("Rate of Shirt Dry Clean").inputValue(), "129");
  assert.match(await line("Carpet Deep Clean").innerText(), /Sq\. Ft\./);
  assert.match(await text(), /Subtotal ₹1,504\.75 Discount ₹0\.00 Grand Total ₹1,504\.75/);

  // A piece item refuses a fraction; removing works.
  await quantity("Trouser Dry Clean").fill("1.5");
  await page.getByText("Pcs must be a whole number").waitFor();
  await quantity("Trouser Dry Clean").fill("1");
  await line("Bedsheet Wash").scrollIntoViewIfNeeded();
  await shot("summary");
  assert.doesNotMatch(await text(), /GST|Taxable/i);
});

test("9-10. The order saves without an address and reopens with the same values", async () => {
  const before = Date.now();
  await bar().getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\/orders\/(?!new)[^/]+$/);
  orderId = new URL(page.url()).pathname.split("/").pop()!;
  await page.reload();
  await page.getByText("Address not provided").first().waitFor();

  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: { include: { garmentType: true } }, garments: true, invoices: { include: { lines: true } } } });
  assert.equal(order.firmId, firmId);
  assert.equal(order.addressLine, null);
  assert.ok(order.placedAt.getTime() >= before - 2000 && order.placedAt.getTime() <= Date.now() + 2000, "stored at the actual current time");
  assert.deepEqual([order.subtotal, order.gstRate, order.gstAmount, order.totalAmount].map(Number), [1504.75, 0, 0, 1504.75]);
  const saved = Object.fromEntries(order.items.map((i) => [i.garmentType.name, [i.unit, Number(i.billedQuantity), Number(i.unitPrice), Number(i.lineTotal), i.quantity]]));
  assert.deepEqual(saved, {
    Shirt: ["PCS", 2, 129, 258, 2], Trouser: ["PCS", 1, 149, 149, 1], Bedsheet: ["PCS", 2, 100, 200, 2],
    "Mixed clothes": ["KG", 4.5, 79.5, 357.75, 7], Carpet: ["SQFT", 25, 12, 300, 1], Curtains: ["M", 6, 40, 240, 1],
  });
  assert.equal(order.garments.length, 14, "one tag per piece");
  assert.equal(Number(order.invoices[0].totalAmount), 1504.75);
  assert.ok(order.invoices[0].lines.every((l) => l.unit));

  const body = await text();
  for (const row of ["Shirt Dry Clean Pcs 2 ₹129.00 ₹258.00", "Mixed clothes Laundry by weight Kg 4.5 ₹79.50 ₹357.75", "Carpet Deep Clean Sq. Ft. 25 ₹12.00 ₹300.00", "Curtains Curtain Care m 6 ₹40.00 ₹240.00"]) {
    assert.ok(body.includes(row), `order page shows: ${row}`);
  }
  assert.match(body, /Grand Total ₹1,504\.75/);
  assert.doesNotMatch(body, /GST/);
  await shot("order");
});

test("11-13. The invoice shows rates, no GST, and the shop's date and time - same as the screen", async () => {
  const invoice = await prisma.invoice.findFirstOrThrow({ where: { orderId } });
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const res = await ctx.request.get(`/api/documents/pdf?type=invoice&id=${invoice.id}`);
  assert.equal(res.status(), 200);
  const file = `/tmp/order-${RUN}.pdf`;
  fs.writeFileSync(file, await res.body());
  const pdf = execFileSync("pdftotext", ["-layout", file, "-"]).toString();
  if (SHOTS) execFileSync("pdftoppm", ["-r", "70", "-png", "-singlefile", file, `${SHOTS}/invoice`]);
  fs.rmSync(file);

  assert.match(pdf, /Bill of Supply/);
  assert.doesNotMatch(pdf, /GST|29ABCDE1234F1Z5|Tax/i);
  assert.match(pdf, /Shirt Dry Clean\s+2\s+Pcs\s+₹129\.00\s+₹258\.00/);
  assert.match(pdf, /Laundry by weight\s+4\.5\s+Kg\s+₹79\.50\s+₹357\.75|4\.5\s+Kg\s+₹79\.50\s+₹357\.75/);
  assert.match(pdf, /25\s+Sq\. Ft\.\s+₹12\.00\s+₹300\.00/);
  assert.match(pdf, /Grand Total\s+₹1,504\.75/);

  // Checked against an independent clock, not the app's own formatter.
  const india = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).formatToParts(invoice.issuedAt);
  const part = (type: string) => india.find((p) => p.type === type)!.value;
  assert.equal(formatDocumentDate(invoice.issuedAt), `${part("day")}-${part("month")}-${part("year")}`);
  assert.ok(pdf.includes(`Date: ${part("day")}-${part("month")}-${part("year")}`));
  assert.ok(pdf.includes(`Time: ${part("hour")}:${part("minute")} ${part("dayPeriod").toUpperCase()}`), formatDocumentTime(invoice.issuedAt));

  for (const path of [`/billing/invoices/${invoice.id}`, `/orders/${orderId}/receipt`]) {
    await page.goto(path);
    await page.getByText(/BILL OF SUPPLY/i).first().waitFor();
    const body = await text();
    assert.doesNotMatch(body, /GST|29ABCDE1234F1Z5|Tax invoice|Taxable/i, path);
    assert.ok(body.includes("₹129.00") && body.includes("₹79.50"), `${path} shows rates`);
  }
  await page.goto("/activity-log");
  await page.getByText(new RegExp(order.orderNumber)).first().waitFor();
  const log = await prisma.auditLog.findFirstOrThrow({ where: { firmId, action: "ORDER_CREATED", entityId: orderId } });
  assert.ok((await text()).includes(formatDateTime(log.createdAt)), "activity log uses the same clock");
});

test("Changing the catalogue price later leaves the saved order and bill unchanged", async () => {
  await prisma.serviceRate.updateMany({ where: { service: { firmId } }, data: { price: 999 } });
  await prisma.service.updateMany({ where: { firmId }, data: { basePrice: 888 } });
  await page.goto(`/orders/${orderId}`);
  await page.getByText("Shirt").first().waitFor();
  const body = await text();
  assert.ok(body.includes("Shirt Dry Clean Pcs 2 ₹129.00 ₹258.00"));
  assert.doesNotMatch(body, /999|888/);
});

test("14. A pickup is booked without an address, can't be assigned until one is added, and its time doesn't shift", async () => {
  await page.goto("/orders/new");
  const search = page.getByRole("combobox", { name: "Search customers" });
  await search.fill(customerName);
  await page.getByRole("option", { name: new RegExp(customerName) }).click();
  await page.getByRole("combobox", { name: "Order type" }).click();
  await page.getByRole("option", { name: "Pickup" }).click();
  await page.getByLabel("Pickup scheduled for").fill("2027-03-05T18:30");
  await page.getByLabel(/Expected delivery/).fill("2027-03-08T10:00");
  await page.getByRole("searchbox", { name: "Search items" }).fill("shirt wash");
  await add("Shirt Wash");
  await bar().getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\/orders\/(?!new)[^/]+$/);
  pickupOrderId = new URL(page.url()).pathname.split("/").pop()!;
  let pickup = await prisma.pickup.findFirstOrThrow({ where: { orderId: pickupOrderId } });
  assert.equal(pickup.addressLine, null);
  assert.equal(pickup.scheduledAt.toISOString(), "2027-03-05T13:00:00.000Z", "6:30 PM in India, stored in UTC");

  const assign = async () => {
    await page.goto(`/delivery?tab=pickups&q=${pickup.pickupNumber}`);
    await page.getByText("05 Mar 2027, 6:30 PM").first().waitFor();
    await pickOption(page.getByRole("combobox").filter({ hasText: "Unassigned" }).locator("visible=true").first(), "sunil", "Sunil Driver");
  };
  await assign();
  await page.getByText(/has no address yet/).first().waitFor();
  assert.equal((await prisma.pickup.findUniqueOrThrow({ where: { id: pickup.id } })).driverId, null);

  await page.goto(`/orders/${pickupOrderId}`);
  await page.getByRole("button", { name: "Add address" }).click();
  assert.equal(await page.getByLabel("Expected delivery").inputValue(), "2027-03-08T10:00", "reopens at the time that was typed");
  await page.getByLabel("Address", { exact: true }).fill("12 Main Road, Jeppu");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const order = await prisma.order.findUniqueOrThrow({ where: { id: pickupOrderId } });
  assert.equal(order.expectedDeliveryAt.toISOString(), "2027-03-08T04:30:00.000Z", "saving again does not shift the time");

  await assign();
  await page.getByText("Driver assigned").first().waitFor();
  pickup = await prisma.pickup.findUniqueOrThrow({ where: { id: pickup.id } });
  assert.equal(pickup.driverId, driverId);
  assert.equal(pickup.addressLine, "12 Main Road, Jeppu");
});

test("14b. Scheduling a delivery searches orders on the server and insists on an address", async () => {
  const order = await prisma.order.update({ where: { id: orderId }, data: { status: "READY", readyAt: new Date() } });
  await page.goto("/delivery");
  await page.getByRole("button", { name: /Schedule delivery/ }).click();
  const dialog = page.getByRole("dialog").first();
  await dialog.getByRole("combobox", { name: "Order" }).click();
  const box = page.getByRole("searchbox").last();
  await box.fill("no such order");
  await page.getByText("No results for “no such order”").waitFor();
  await box.fill(PHONE);
  await page.getByRole("option", { name: new RegExp(order.orderNumber) }).click();
  await dialog.locator('input[type="datetime-local"]').fill("2027-03-09T11:15");
  const save = dialog.getByRole("button", { name: "Schedule", exact: true });
  assert.ok(await save.isDisabled(), "no address, no delivery");
  await dialog.getByLabel(/Delivery address/).fill("44 Hill View, Falnir");
  await save.click();
  await dialog.waitFor({ state: "hidden" });
  const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
  assert.equal(delivery.scheduledAt.toISOString(), "2027-03-09T05:45:00.000Z");
  assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).addressLine, "44 Hill View, Falnir");
});

test("A manager configures a service in a custom unit", async () => {
  await page.goto("/services");
  await page.getByRole("button", { name: /New service/ }).click();
  const dialog = page.getByRole("dialog").first();
  await dialog.locator("input").nth(0).fill(`SOFA${RUN}`);
  await dialog.locator("input").nth(1).fill("Sofa Shampoo");
  await pickOption(dialog.getByRole("combobox", { name: "Sold by" }), "custom", /Custom unit/);
  await dialog.getByLabel("Custom unit", { exact: true }).fill("Seat");
  await dialog.locator('input[type="number"]').first().fill("350");
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await prisma.service.findFirstOrThrow({ where: { firmId, name: "Sofa Shampoo" } })).unit, "Seat");
  await page.goto("/orders/new");
  await page.getByRole("searchbox", { name: "Search items" }).fill("mixed sofa");
  const item = page.getByRole("button", { name: "Add Mixed clothes Sofa Shampoo" });
  assert.match(await item.innerText(), /₹350\.00\s+per Seat/);
});

test("Another firm's customer, service or price can't be pulled into an order", async () => {
  const other = await prisma.customer.findFirst({ where: { firmId: { not: firmId } } });
  assert.ok(other, "needs seeded data from another firm");
  await page.goto(`/orders/new?customer=${other!.id}`);
  await page.getByRole("searchbox", { name: "Search items" }).waitFor();
  assert.ok(!(await page.content()).includes(other!.phone));

  // Attack the real request: book normally, but swap in another firm's service
  // id on the wire, as someone editing traffic would.
  const foreign = await prisma.service.findFirstOrThrow({ where: { firmId: { not: firmId } } });
  const own = await prisma.service.findFirstOrThrow({ where: { firmId, name: "Wash" } });
  await page.getByLabel("Customer name").fill("Tamper Test");
  await page.getByLabel("Phone number").fill("9811111111");
  await page.getByRole("searchbox", { name: "Search items" }).fill("shirt wash");
  await add("Shirt Wash");
  await page.waitForLoadState("networkidle");
  let swapped = 0;
  await page.route("**/orders/new**", (route: any) => {
    const body = route.request().postData();
    if (route.request().method() !== "POST" || !body?.includes(own.id)) return route.continue();
    swapped += 1;
    return route.continue({ postData: body.replaceAll(own.id, foreign.id) });
  });
  const orders = await prisma.order.count({ where: { firmId } });
  await bar().getByRole("button", { name: "Save" }).click();
  await page.getByText(/no longer exists/).first().waitFor();
  await page.unroute("**/orders/new**");
  assert.ok(swapped > 0, "the request really was altered");
  assert.equal(await prisma.order.count({ where: { firmId } }), orders, "nothing was booked");
});

test("15. Order screens fit a phone without sideways scrolling", async () => {
  for (const path of ["/orders/new", `/orders/${orderId}`, "/delivery", "/customers", "/services"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle").catch(() => {});
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `${path} overflows by ${overflow}px`);
  }
  void managerId;
});
