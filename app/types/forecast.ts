export type UrgencyLevel = "CRITICAL" | "URGENT" | "WARNING" | "OK" | "UNKNOWN";
export type YoyDataQuality = "full_yoy" | "mom_annualized" | "insufficient";
export type YoyComparisonMode = "calendar_month" | "rolling_30" | "rolling_90";

export interface ProductForecast {
  productId: string;
  title: string;
  vendor: string | null;
  currentInventory: number;

  velocityRaw: number;
  velocityWeighted: number;
  velocityTrendAdjusted: number;

  yoyGrowthRate: number | null;
  yoyDataQuality: YoyDataQuality;

  estimatedStockoutDate: Date | null;
  reorderDate: Date | null;
  daysUntilStockout: number | null;
  daysUntilReorder: number | null;

  suggestedReorderQty: number;
  leadTimeDaysUsed: number;
  safetyStockDaysUsed: number;

  urgency: UrgencyLevel;
}

export interface LeadTimeResolution {
  leadTimeDays: number;
  safetyStockDays: number;
  source: "product" | "vendor" | "global";
}

export interface DailySalesRecord {
  date: Date | string;
  unitsSold: number;
  revenue: number;
  orderCount: number;
}

export interface ForecastApiResponse {
  forecasts: ProductForecast[];
  totalProducts: number;
  summary: {
    critical: number;
    urgent: number;
    warning: number;
  };
  needsSync: boolean;
}
