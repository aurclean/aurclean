import { formatDistanceToNowStrict } from "date-fns";

/**
 * All business dates and times, in one place.
 *
 * Timestamps are stored in UTC. They are shown - and typed - in the business
 * timezone, whatever timezone the server or the browser happens to be in:
 * formatting with the machine's own zone is what made an Indian shop's 9:30 AM
 * print as 4:00 AM on a server running in UTC.
 */
export const BUSINESS_TIME_ZONE = process.env.NEXT_PUBLIC_BUSINESS_TIME_ZONE || "Asia/Kolkata";

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const partsFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

interface WallTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** What the clock on the shop wall reads at an instant. */
function wallTime(value: Date | string): WallTime | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const map: Record<string, number> = {};
  for (const part of partsFormatter.formatToParts(date)) map[part.type] = Number(part.value);
  return { year: map.year, month: map.month, day: map.day, hour: map.hour, minute: map.minute, second: map.second };
}

/** The instant at which the shop's clock reads the given date and time. */
function instantOf(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const offsetAt = (instant: number) => {
    const w = wallTime(new Date(instant))!;
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(instant / 1000) * 1000;
  };
  // Two passes settle zones whose offset changes near the target.
  const first = target - offsetAt(target);
  return new Date(target - offsetAt(first));
}

const pad = (value: number) => String(value).padStart(2, "0");
const hour12 = (hour: number) => hour % 12 || 12;
const meridiem = (hour: number) => (hour < 12 ? "AM" : "PM");

type DateInput = Date | string | null | undefined;

function show(value: DateInput, empty: string, render: (w: WallTime) => string): string {
  if (!value) return empty;
  const w = wallTime(value);
  return w ? render(w) : empty;
}

const dateText = (w: WallTime) => `${pad(w.day)} ${MONTHS[w.month - 1]} ${w.year}`;
const timeText = (w: WallTime) => `${hour12(w.hour)}:${pad(w.minute)} ${meridiem(w.hour)}`;

/** 30 Dec 2026 */
export const formatDate = (value: DateInput) => show(value, "—", dateText);
/** 30 Dec 2026, 9:30 AM */
export const formatDateTime = (value: DateInput) => show(value, "—", (w) => `${dateText(w)}, ${timeText(w)}`);
/** 9:30 AM */
export const formatTime = (value: DateInput) => show(value, "—", timeText);
/** 30 Dec */
export const formatDayMonth = (value: DateInput) => show(value, "—", (w) => `${pad(w.day)} ${MONTHS[w.month - 1]}`);
/** 30-12-2026, as printed on bills and challans */
export const formatDocumentDate = (value: DateInput) => show(value, "", (w) => `${pad(w.day)}-${pad(w.month)}-${w.year}`);
/** 09:30 AM, as printed on bills and challans */
export const formatDocumentTime = (value: DateInput) =>
  show(value, "", (w) => `${pad(hour12(w.hour))}:${pad(w.minute)} ${meridiem(w.hour)}`);

export function formatRelative(value: DateInput): string {
  if (!value) return "—";
  return `${formatDistanceToNowStrict(new Date(value))} ago`;
}

/** Value for <input type="date"> */
export const toInputDate = (value: DateInput) => show(value, "", (w) => `${w.year}-${pad(w.month)}-${pad(w.day)}`);
/** Value for <input type="datetime-local"> */
export const toInputDateTime = (value: DateInput) =>
  show(value, "", (w) => `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`);

/** Today's date at the shop, as yyyy-MM-dd. */
export const todayInput = () => toInputDate(new Date());

/** The calendar year at the shop. */
export const businessYear = (value: Date = new Date()) => wallTime(value)!.year;

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;

/**
 * Reads what a form sends. A date or date-time WITHOUT a zone (what
 * `date` and `datetime-local` inputs produce) means shop time; anything that
 * carries its own zone (an ISO string, a Date) is already an exact instant and
 * is left alone, so nothing is ever converted twice.
 */
export function parseBusinessDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const text = value.trim();
  const local = LOCAL_INPUT.exec(text);
  if (local) {
    const [year, month, day, hour, minute, second] = local.slice(1).map((part) => Number(part ?? 0));
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59) return null;
    return instantOf(year, month, day, hour, minute, second);
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A calendar day with no time (database DATE columns such as attendance and
 * leave). Held as midnight UTC, which is how those columns are read and
 * written, so the day can never slip to the one before or after.
 */
export function calendarDate(value: Date | string): Date | null {
  const parsed = parseBusinessDate(value);
  if (!parsed) return null;
  const w = wallTime(parsed)!;
  return new Date(Date.UTC(w.year, w.month - 1, w.day));
}

export function startOfBusinessDay(value: Date = new Date()): Date {
  const w = wallTime(value)!;
  return instantOf(w.year, w.month, w.day);
}

export function endOfBusinessDay(value: Date = new Date()): Date {
  const w = wallTime(value)!;
  return instantOf(w.year, w.month, w.day, 23, 59, 59, 999);
}

/** Midnight at the shop, `days` calendar days away from the given day. */
export function addBusinessDays(value: Date, days: number): Date {
  const w = wallTime(value)!;
  const shifted = new Date(Date.UTC(w.year, w.month - 1, w.day + days));
  return instantOf(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

export function businessMonthRange(value: Date = new Date()): DateRange {
  const w = wallTime(value)!;
  const lastDay = new Date(Date.UTC(w.year, w.month, 0)).getUTCDate();
  return { from: instantOf(w.year, w.month, 1), to: instantOf(w.year, w.month, lastDay, 23, 59, 59, 999) };
}

/** The given clock time ("09:30") on a calendar day. */
export function timeOnDay(day: Date, hour: number, minute: number): Date {
  return instantOf(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, minute);
}

export type DateRangePreset =
  | "today"
  | "yesterday"
  | "last7"
  | "last30"
  | "this_week"
  | "this_month"
  | "all";

export interface DateRange {
  from: Date;
  to: Date;
}

export function resolveDateRange(
  preset: DateRangePreset | undefined,
  fromParam?: string,
  toParam?: string,
): DateRange | undefined {
  const now = new Date();

  if (fromParam || toParam) {
    const from = fromParam ? parseBusinessDate(fromParam) : addBusinessDays(now, -30);
    const to = toParam ? parseBusinessDate(toParam) : now;
    if (!from || !to) return undefined;
    return { from: startOfBusinessDay(from), to: endOfBusinessDay(to) };
  }

  const today = { from: startOfBusinessDay(now), to: endOfBusinessDay(now) };
  switch (preset) {
    case "today":
      return today;
    case "yesterday": {
      const from = addBusinessDays(now, -1);
      return { from, to: endOfBusinessDay(from) };
    }
    case "last7":
      return { from: addBusinessDays(now, -6), to: today.to };
    case "last30":
      return { from: addBusinessDays(now, -29), to: today.to };
    case "this_week": {
      const w = wallTime(now)!;
      const sinceMonday = (new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay() + 6) % 7;
      return {
        from: addBusinessDays(now, -sinceMonday),
        to: endOfBusinessDay(addBusinessDays(now, 6 - sinceMonday)),
      };
    }
    case "this_month":
      return businessMonthRange(now);
    default:
      return undefined;
  }
}

export const DATE_PRESETS: { value: DateRangePreset; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "last7", label: "Last 7 days" },
  { value: "last30", label: "Last 30 days" },
  { value: "this_week", label: "This week" },
  { value: "this_month", label: "This month" },
  { value: "all", label: "All time" },
];

export function todayRange(): DateRange {
  return { from: startOfBusinessDay(), to: endOfBusinessDay() };
}

/** Every calendar day in a range as yyyy-MM-dd, for charts. */
export function eachBusinessDay(range: DateRange): string[] {
  const days: string[] = [];
  for (let day = startOfBusinessDay(range.from); day <= range.to; day = addBusinessDays(new Date(day.getTime() + DAY_MS / 2), 1)) {
    days.push(toInputDate(day));
  }
  return days;
}

export function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

/** Turnaround time in hours between two timestamps. */
export function hoursBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / (1000 * 60 * 60);
}
