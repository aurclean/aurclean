/** Pure logic: money, units and business-time handling. Run under several TZs. */
import assert from "node:assert/strict";
import test from "node:test";

import * as d from "@/lib/dates";
import { billTotalLabel, computeTotals, lineAmount } from "@/lib/money";
import { formatQuantity, piecesFor, pricingModeFor, quantityProblem, unitLabel, weightKgFor } from "@/lib/units";
import { dateSchema, calendarDateSchema, optionalDate } from "@/lib/validations/common";

test("rate x quantity is exact to the paisa", () => {
  for (const [rate, qty, want] of [[129, 2, 258], [1.15, 3, 3.45], [79.5, 4.5, 357.75], [0.1, 3, 0.3], [33.33, 0.333, 11.1], [2.65, 0.5, 1.33], [120, 0.125, 15], [99999.99, 4999.999, 499999850]]) {
    assert.equal(lineAmount(rate, qty), want, `${rate} x ${qty}`);
  }
});

test("the example from the request: 258 + 149 + 200 = 607, no tax added", () => {
  const subtotal = lineAmount(129, 2) + lineAmount(149, 1) + lineAmount(100, 2);
  const totals = computeTotals({ subtotal, discountAmount: 0 });
  assert.equal(totals.subtotal, 607);
  assert.equal(totals.gstAmount, 0);
  assert.equal(totals.totalAmount, 607);
  assert.equal(billTotalLabel(0), "Grand Total");
});

test("units: labels, steps, tags, custom units", () => {
  assert.deepEqual(["PCS", "KG", "SQFT", "M", "Panel"].map(unitLabel), ["Pcs", "Kg", "Sq. Ft.", "m", "Panel"]);
  assert.equal(quantityProblem("PCS", 2.5), "Pcs must be a whole number");
  assert.equal(quantityProblem("KG", 4.5), null);
  assert.equal(quantityProblem("DOZEN", 1.5), null);
  assert.ok(quantityProblem("DOZEN", 1.3));
  assert.ok(quantityProblem("KG", 0));
  assert.equal(piecesFor("DOZEN", 1.5), 18);
  assert.equal(piecesFor("PCS", 3), 3);
  assert.equal(piecesFor("KG", 4.5), null);
  assert.equal(pricingModeFor("Panel"), "PER_PIECE");
  assert.equal(weightKgFor("G", 750), 0.75);
  assert.equal(formatQuantity(4.5), "4.5");
});

test("an instant prints in shop time whatever timezone this process runs in", () => {
  const instant = "2026-12-30T20:11:00.000Z"; // 01:41 next day in India
  assert.equal(d.formatDateTime(instant), "31 Dec 2026, 1:41 AM");
  assert.equal(d.formatDocumentDate(instant), "31-12-2026");
  assert.equal(d.formatDocumentTime(instant), "01:41 AM");
  assert.equal(d.formatTime("2026-12-30T06:30:00Z"), "12:00 PM");
  assert.equal(d.formatTime("2026-12-30T18:30:00Z"), "12:00 AM");
  assert.equal(d.businessYear(new Date("2026-12-31T19:00:00Z")), 2027);
});

test("form values are read as shop time once, and survive save / reopen", () => {
  const typed = "2026-12-30T18:00";
  const saved = dateSchema.parse(typed);
  assert.equal(saved.toISOString(), "2026-12-30T12:30:00.000Z");
  assert.equal(d.toInputDateTime(saved), typed);
  assert.equal(dateSchema.parse(saved.toISOString()).getTime(), saved.getTime(), "an exact instant is not converted again");
  assert.equal(d.toInputDate(dateSchema.parse("2026-12-30")), "2026-12-30");
  assert.equal(optionalDate.parse(""), null);
  for (const bad of ["", "nonsense", "2026-02-31", "2026-12-30T25:00"]) assert.equal(dateSchema.safeParse(bad).success, false, bad);
});

test("calendar-day columns never slip a day", () => {
  const day = calendarDateSchema.parse("2026-12-30");
  assert.equal(day.toISOString(), "2026-12-30T00:00:00.000Z");
  assert.equal(d.formatDate(day), "30 Dec 2026");
  assert.equal(d.calendarDate(new Date("2026-12-30T20:00:00Z"))!.toISOString().slice(0, 10), "2026-12-31");
  assert.equal(d.timeOnDay(day, 9, 30).toISOString(), "2026-12-30T04:00:00.000Z");
});

test("day and month ranges follow the shop's midnight", () => {
  const range = d.resolveDateRange(undefined, "2026-12-01", "2026-12-31")!;
  assert.equal(range.from.toISOString(), "2026-11-30T18:30:00.000Z");
  assert.equal(range.to.toISOString(), "2026-12-31T18:29:59.999Z");
  assert.equal(d.eachBusinessDay(range).length, 31);
  assert.deepEqual([d.eachBusinessDay(range)[0], d.eachBusinessDay(range).at(-1)], ["2026-12-01", "2026-12-31"]);
  const today = d.todayRange();
  assert.equal(today.to.getTime() - today.from.getTime(), 86_400_000 - 1);
  const week = d.resolveDateRange("this_week")!;
  assert.equal(new Date(`${d.toInputDate(week.from)}T00:00Z`).getUTCDay(), 1, "weeks start on Monday");
  assert.equal(d.toInputDate(d.businessMonthRange(new Date("2028-02-10T00:00:00Z")).to), "2028-02-29");
});
