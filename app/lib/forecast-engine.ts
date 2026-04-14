import type {
  DailySalesRecord,
  ProductForecast,
  LeadTimeResolution,
  UrgencyLevel,
  YoyDataQuality,
} from "~/types/forecast";

// ─── Constants ───────────────────────────────────────────────────────────────

const HALF_LIFE_DAYS = 7;
const DECAY_CONSTANT = Math.LN2 / HALF_LIFE_DAYS;
const MIN_DAILY_GROWTH = 0.995; // max ~84% annual decline
const MAX_DAILY_GROWTH = 1.005; // max ~525% annual growth
const MAX_FORECAST_DAYS = 365;

// ─── YOY Growth ──────────────────────────────────────────────────────────────

/**
 * Calendar-month YOY growth: compares sales in the same month across two years.
 * Returns a decimal (0.25 = +25%), or null if prior year had zero sales.
 */
export function yoyGrowthCalendarMonth(
  salesData: DailySalesRecord[],
  targetYear: number,
  targetMonth: number
): number | null {
  const currentStart = new Date(targetYear, targetMonth - 1, 1);
  const currentEnd = new Date(targetYear, targetMonth, 0); // last day of month

  const priorStart = new Date(targetYear - 1, targetMonth - 1, 1);
  const priorEnd = new Date(targetYear - 1, targetMonth, 0);

  const currentSales = sumUnitsSold(salesData, currentStart, currentEnd);
  const priorSales = sumUnitsSold(salesData, priorStart, priorEnd);

  if (priorSales === 0 && currentSales === 0) return 0;
  if (priorSales === 0) return null; // infinite growth — new product
  if (currentSales === 0) return -1; // -100%

  return (currentSales - priorSales) / priorSales;
}

/**
 * Rolling-window YOY growth: compares the last N days to the same N days
 * one year ago.
 */
export function yoyGrowthRolling(
  salesData: DailySalesRecord[],
  windowDays: number = 30,
  referenceDate: Date = new Date()
): number | null {
  const today = stripTime(referenceDate);

  const currentStart = addDays(today, -windowDays);
  const currentSales = sumUnitsSold(salesData, currentStart, today);

  const priorEnd = addDays(today, -365);
  const priorStart = addDays(priorEnd, -windowDays);
  const priorSales = sumUnitsSold(salesData, priorStart, priorEnd);

  if (priorSales === 0 && currentSales === 0) return 0;
  if (priorSales === 0) return null;

  return (currentSales - priorSales) / priorSales;
}

/**
 * Picks the best available YOY metric based on data maturity.
 * - >= 365 days history: full calendar-month YOY
 * - 60–364 days: annualized MoM as proxy
 * - < 60 days: null (insufficient data)
 */
export function yoyGrowthWithFallback(
  salesData: DailySalesRecord[],
  firstSeenAt: Date,
  referenceDate: Date = new Date()
): { rate: number | null; quality: YoyDataQuality } {
  const today = stripTime(referenceDate);
  const daysOfHistory = daysBetween(firstSeenAt, today);

  if (daysOfHistory >= 365) {
    const rate = yoyGrowthCalendarMonth(
      salesData,
      today.getFullYear(),
      today.getMonth() + 1
    );
    return { rate, quality: "full_yoy" };
  }

  if (daysOfHistory >= 60) {
    // Month-over-month, annualized
    const recent30 = sumUnitsSold(salesData, addDays(today, -30), today);
    const prior30 = sumUnitsSold(salesData, addDays(today, -60), addDays(today, -31));

    if (prior30 === 0) return { rate: null, quality: "mom_annualized" };

    const momRate = (recent30 - prior30) / prior30;
    const annualized = Math.pow(1 + momRate, 12) - 1;
    return { rate: annualized, quality: "mom_annualized" };
  }

  return { rate: null, quality: "insufficient" };
}

// ─── Sales Velocity ──────────────────────────────────────────────────────────

/**
 * Raw (unweighted) velocity: simple average units/day over a window.
 */
export function rawVelocity(
  salesData: DailySalesRecord[],
  windowDays: number = 30,
  firstSeenAt: Date = new Date(0),
  referenceDate: Date = new Date()
): number {
  const today = stripTime(referenceDate);
  const windowStart = addDays(today, -windowDays);
  const effectiveStart = windowStart > firstSeenAt ? windowStart : firstSeenAt;
  const effectiveDays = daysBetween(effectiveStart, today);

  if (effectiveDays <= 0) return 0;

  const totalUnits = sumUnitsSold(salesData, effectiveStart, today);
  return totalUnits / effectiveDays;
}

/**
 * Weighted velocity using exponential decay (half-life = 7 days).
 * Recent days are weighted more heavily.
 */
export function weightedVelocity(
  salesData: DailySalesRecord[],
  windowDays: number = 30,
  referenceDate: Date = new Date()
): number {
  const today = stripTime(referenceDate);
  const windowStart = addDays(today, -windowDays);

  let weightedSum = 0;
  let weightSum = 0;

  for (const record of salesData) {
    const recordDate = stripTime(new Date(record.date));
    if (recordDate < windowStart || recordDate > today) continue;

    const daysAgo = daysBetween(recordDate, today);
    const weight = Math.exp(-DECAY_CONSTANT * daysAgo);
    weightedSum += record.unitsSold * weight;
    weightSum += weight;
  }

  if (weightSum === 0) return 0;
  return weightedSum / weightSum;
}

/**
 * Trend-adjusted velocity: blends weighted velocity with YOY growth factor.
 */
export function trendAdjustedVelocity(
  salesData: DailySalesRecord[],
  firstSeenAt: Date,
  windowDays: number = 30,
  referenceDate: Date = new Date()
): number {
  const baseVelocity = weightedVelocity(salesData, windowDays, referenceDate);
  const { rate: yoyRate } = yoyGrowthWithFallback(salesData, firstSeenAt, referenceDate);

  if (yoyRate === null) return baseVelocity;

  const dailyGrowthFactor = clamp(
    Math.pow(1 + yoyRate, 1 / 365),
    MIN_DAILY_GROWTH,
    MAX_DAILY_GROWTH
  );

  return baseVelocity * dailyGrowthFactor;
}

// ─── Stockout Date ───────────────────────────────────────────────────────────

/**
 * Estimates stockout date using growth-adjusted velocity.
 *
 * Uses the analytical formula for geometric series:
 *   N = ln(1 + inventory * (g - 1) / velocity) / ln(g)
 *
 * Falls back to simple division when growth is negligible.
 */
export function estimateStockoutDate(
  currentInventory: number,
  salesData: DailySalesRecord[],
  firstSeenAt: Date,
  windowDays: number = 30,
  referenceDate: Date = new Date()
): Date | null {
  const today = stripTime(referenceDate);
  const velocity = weightedVelocity(salesData, windowDays, referenceDate);

  if (velocity <= 0) {
    return currentInventory <= 0 ? today : null; // not selling
  }
  if (currentInventory <= 0) return today;

  const { rate: yoyRate } = yoyGrowthWithFallback(salesData, firstSeenAt, referenceDate);

  let daysUntilStockout: number;

  if (yoyRate === null || Math.abs(yoyRate) < 0.01) {
    // No growth data or negligible growth — simple division
    daysUntilStockout = currentInventory / velocity;
  } else {
    const g = clamp(
      Math.pow(1 + yoyRate, 1 / 365),
      MIN_DAILY_GROWTH,
      MAX_DAILY_GROWTH
    );

    if (Math.abs(g - 1) < 1e-8) {
      daysUntilStockout = currentInventory / velocity;
    } else {
      const inner = 1 + (currentInventory * (g - 1)) / velocity;
      if (inner <= 0) return null; // declining so fast inventory never runs out
      daysUntilStockout = Math.log(inner) / Math.log(g);
    }
  }

  daysUntilStockout = Math.min(daysUntilStockout, MAX_FORECAST_DAYS);
  return addDays(today, Math.ceil(daysUntilStockout));
}

// ─── Reorder Date ────────────────────────────────────────────────────────────

/**
 * Calculates the reorder date = stockout date - lead time - safety stock.
 */
export function calculateReorderDate(
  stockoutDate: Date | null,
  leadTime: LeadTimeResolution,
  referenceDate: Date = new Date()
): Date | null {
  if (!stockoutDate) return null;

  const today = stripTime(referenceDate);
  const bufferDays = leadTime.leadTimeDays + leadTime.safetyStockDays;
  const reorderDate = addDays(stockoutDate, -bufferDays);

  // If reorder date is in the past, return today (already overdue)
  return reorderDate < today ? today : reorderDate;
}

/**
 * Suggests how many units to reorder to cover lead time + safety + coverage.
 */
export function suggestedReorderQuantity(
  salesData: DailySalesRecord[],
  firstSeenAt: Date,
  leadTime: LeadTimeResolution,
  coverageDays: number = 60,
  windowDays: number = 30,
  referenceDate: Date = new Date()
): number {
  const velocity = weightedVelocity(salesData, windowDays, referenceDate);
  if (velocity <= 0) return 0;

  const totalDays =
    leadTime.leadTimeDays + leadTime.safetyStockDays + coverageDays;

  const { rate: yoyRate } = yoyGrowthWithFallback(salesData, firstSeenAt, referenceDate);
  const g = clamp(
    Math.pow(1 + (yoyRate ?? 0), 1 / 365),
    MIN_DAILY_GROWTH,
    MAX_DAILY_GROWTH
  );

  let totalUnits: number;
  if (Math.abs(g - 1) < 1e-8) {
    totalUnits = velocity * totalDays;
  } else {
    totalUnits = velocity * (Math.pow(g, totalDays) - 1) / (g - 1);
  }

  return Math.ceil(totalUnits);
}

// ─── Urgency Classification ─────────────────────────────────────────────────

export function classifyUrgency(
  reorderDate: Date | null,
  velocity: number,
  referenceDate: Date = new Date()
): UrgencyLevel {
  const today = stripTime(referenceDate);

  if (reorderDate === null && velocity > 0) return "UNKNOWN";
  if (reorderDate === null) return "OK";

  const daysUntilReorder = daysBetween(today, reorderDate);

  if (daysUntilReorder <= 0) return "CRITICAL";
  if (daysUntilReorder <= 7) return "URGENT";
  if (daysUntilReorder <= 14) return "WARNING";
  return "OK";
}

// ─── Full Forecast Computation ───────────────────────────────────────────────

export interface ComputeForecastInput {
  productId: string;
  title: string;
  vendor: string | null;
  currentInventory: number;
  firstSeenAt: Date;
  salesData: DailySalesRecord[];
  leadTime: LeadTimeResolution;
  windowDays?: number;
  referenceDate?: Date;
}

export function computeProductForecast(
  input: ComputeForecastInput
): ProductForecast {
  const {
    productId,
    title,
    vendor,
    currentInventory,
    firstSeenAt,
    salesData,
    leadTime,
    windowDays = 30,
    referenceDate = new Date(),
  } = input;

  const today = stripTime(referenceDate);

  const velRaw = rawVelocity(salesData, windowDays, firstSeenAt, referenceDate);
  const velWeighted = weightedVelocity(salesData, windowDays, referenceDate);
  const velTrend = trendAdjustedVelocity(salesData, firstSeenAt, windowDays, referenceDate);

  const { rate: yoyRate, quality: yoyQuality } = yoyGrowthWithFallback(
    salesData,
    firstSeenAt,
    referenceDate
  );

  const stockoutDate = estimateStockoutDate(
    currentInventory,
    salesData,
    firstSeenAt,
    windowDays,
    referenceDate
  );

  const reorderDate = calculateReorderDate(stockoutDate, leadTime, referenceDate);

  const daysUntilStockout = stockoutDate
    ? daysBetween(today, stockoutDate)
    : null;
  const daysUntilReorder = reorderDate
    ? daysBetween(today, reorderDate)
    : null;

  const urgency = classifyUrgency(reorderDate, velWeighted, referenceDate);

  const suggestedQty = suggestedReorderQuantity(
    salesData,
    firstSeenAt,
    leadTime,
    60,
    windowDays,
    referenceDate
  );

  return {
    productId,
    title,
    vendor,
    currentInventory,
    velocityRaw: round2(velRaw),
    velocityWeighted: round2(velWeighted),
    velocityTrendAdjusted: round2(velTrend),
    yoyGrowthRate: yoyRate !== null ? round4(yoyRate) : null,
    yoyDataQuality: yoyQuality,
    estimatedStockoutDate: stockoutDate,
    reorderDate,
    daysUntilStockout,
    daysUntilReorder,
    suggestedReorderQty: suggestedQty,
    leadTimeDaysUsed: leadTime.leadTimeDays,
    safetyStockDaysUsed: leadTime.safetyStockDays,
    urgency,
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function sumUnitsSold(
  data: DailySalesRecord[],
  from: Date,
  to: Date
): number {
  let total = 0;
  for (const r of data) {
    const d = stripTime(new Date(r.date));
    if (d >= from && d <= to) {
      total += r.unitsSold;
    }
  }
  return total;
}

function stripTime(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  const result = new Date(d);
  result.setDate(result.getDate() + n);
  return result;
}

function daysBetween(a: Date, b: Date): number {
  const msPerDay = 86400000;
  return Math.round((stripTime(b).getTime() - stripTime(a).getTime()) / msPerDay);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
