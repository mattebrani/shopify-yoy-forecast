import { json, type LoaderFunctionArgs } from "@remix-run/node";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";
import { computeProductForecast } from "~/lib/forecast-engine";
import { resolveLeadTimeBatch } from "~/lib/lead-time-resolver";
import type { DailySalesRecord, ProductForecast } from "~/types/forecast";

/**
 * GET /api/forecast
 *
 * Returns forecast data for all active products.
 * Query params:
 *   - limit: max products to return (default 50)
 *   - sort: "urgency" | "stockout" | "growth" (default "urgency")
 *   - windowDays: velocity window (default from shop settings or 30)
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const shopDomain = session.shop;

  const url = new URL(request.url);
  const limit = parseInt(url.searchParams.get("limit") || "50", 10);
  const sort = url.searchParams.get("sort") || "urgency";

  // Get shop settings
  const settings = await prisma.shopSettings.findUnique({
    where: { shopDomain },
  });
  const windowDays = settings?.velocityWindowDays ?? 30;

  // Fetch all active products
  const products = await prisma.product.findMany({
    where: { status: "active" },
    include: {
      dailySales: {
        orderBy: { date: "asc" },
      },
    },
  });

  if (products.length === 0) {
    return json({ forecasts: [], totalProducts: 0, needsSync: true });
  }

  // Batch-resolve lead times
  const leadTimes = await resolveLeadTimeBatch(
    products.map((p) => ({ id: p.id, vendor: p.vendor })),
    shopDomain
  );

  // Compute forecasts
  const forecasts: ProductForecast[] = products.map((product) => {
    const salesData: DailySalesRecord[] = product.dailySales.map((s) => ({
      date: s.date,
      unitsSold: s.unitsSold,
      revenue: s.revenue,
      orderCount: s.orderCount,
    }));

    const leadTime = leadTimes.get(product.id) || {
      leadTimeDays: 14,
      safetyStockDays: 7,
      source: "global" as const,
    };

    return computeProductForecast({
      productId: product.id,
      title: product.title,
      vendor: product.vendor,
      currentInventory: product.currentInventory,
      firstSeenAt: product.firstSeenAt,
      salesData,
      leadTime,
      windowDays,
    });
  });

  // Sort
  const urgencyOrder = { CRITICAL: 0, URGENT: 1, WARNING: 2, UNKNOWN: 3, OK: 4 };
  if (sort === "urgency") {
    forecasts.sort(
      (a, b) => urgencyOrder[a.urgency] - urgencyOrder[b.urgency]
    );
  } else if (sort === "stockout") {
    forecasts.sort((a, b) => (a.daysUntilStockout ?? 999) - (b.daysUntilStockout ?? 999));
  } else if (sort === "growth") {
    forecasts.sort(
      (a, b) => (b.yoyGrowthRate ?? -999) - (a.yoyGrowthRate ?? -999)
    );
  }

  // Summary stats
  const critical = forecasts.filter((f) => f.urgency === "CRITICAL").length;
  const urgent = forecasts.filter((f) => f.urgency === "URGENT").length;
  const warning = forecasts.filter((f) => f.urgency === "WARNING").length;

  return json({
    forecasts: forecasts.slice(0, limit),
    totalProducts: forecasts.length,
    summary: { critical, urgent, warning },
    needsSync: false,
  });
}
