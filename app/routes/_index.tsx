import { json, type LoaderFunctionArgs } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import { useState } from "react";
import prisma from "~/db.server";
import { computeProductForecast } from "~/lib/forecast-engine";
import { resolveLeadTimeBatch } from "~/lib/lead-time-resolver";
import type { DailySalesRecord, ProductForecast, UrgencyLevel } from "~/types/forecast";

const SHOP_DOMAIN = "heavenly-tea-leaves.myshopify.com";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const settings = await prisma.shopSettings.findUnique({
    where: { shopDomain: SHOP_DOMAIN },
  });
  const windowDays = settings?.velocityWindowDays ?? 30;

  const products = await prisma.product.findMany({
    where: { status: "active" },
    include: { dailySales: { orderBy: { date: "asc" } } },
  });

  if (products.length === 0) {
    return json({ forecasts: [], summary: { critical: 0, urgent: 0, warning: 0 }, totalProducts: 0 });
  }

  const leadTimes = await resolveLeadTimeBatch(
    products.map((p) => ({ id: p.id, vendor: p.vendor })),
    SHOP_DOMAIN
  );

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

  const urgencyOrder: Record<UrgencyLevel, number> = {
    CRITICAL: 0, URGENT: 1, WARNING: 2, UNKNOWN: 3, OK: 4,
  };
  forecasts.sort((a, b) => urgencyOrder[a.urgency] - urgencyOrder[b.urgency]);

  const summary = {
    critical: forecasts.filter((f) => f.urgency === "CRITICAL").length,
    urgent: forecasts.filter((f) => f.urgency === "URGENT").length,
    warning: forecasts.filter((f) => f.urgency === "WARNING").length,
  };

  return json({
    forecasts: JSON.parse(JSON.stringify(forecasts)),
    summary,
    totalProducts: forecasts.length,
  });
};

export default function PreviewDashboard() {
  const { forecasts, summary, totalProducts } = useLoaderData<typeof loader>();
  const [sortBy, setSortBy] = useState("urgency");
  const [filterQuery, setFilterQuery] = useState("");

  const filtered = forecasts.filter((f: any) =>
    !filterQuery ||
    f.title.toLowerCase().includes(filterQuery.toLowerCase()) ||
    (f.vendor && f.vendor.toLowerCase().includes(filterQuery.toLowerCase()))
  );

  const sorted = [...filtered].sort((a: any, b: any) => {
    if (sortBy === "stockout") return (a.daysUntilStockout ?? 999) - (b.daysUntilStockout ?? 999);
    if (sortBy === "growth") return (b.yoyGrowthRate ?? -999) - (a.yoyGrowthRate ?? -999);
    if (sortBy === "velocity") return b.velocityWeighted - a.velocityWeighted;
    const o: Record<string, number> = { CRITICAL: 0, URGENT: 1, WARNING: 2, UNKNOWN: 3, OK: 4 };
    return (o[a.urgency] ?? 4) - (o[b.urgency] ?? 4);
  });

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>YOY Inventory Forecast - Heavenly Tea Leaves</title>
        <style dangerouslySetInnerHTML={{ __html: STYLES }} />
      </head>
      <body>
        <div className="container">
          <header className="header">
            <h1>Inventory Forecast</h1>
            <span className="subtitle">Heavenly Tea Leaves - {totalProducts} products tracked</span>
          </header>

          {/* Summary Cards */}
          <div className="summary-grid">
            <div className="card summary-card critical-card">
              <div className="card-number">{summary.critical}</div>
              <div className="card-label">Critical</div>
              <div className="card-desc">Past reorder date</div>
            </div>
            <div className="card summary-card urgent-card">
              <div className="card-number">{summary.urgent}</div>
              <div className="card-label">Urgent</div>
              <div className="card-desc">Reorder within 7 days</div>
            </div>
            <div className="card summary-card warning-card">
              <div className="card-number">{summary.warning}</div>
              <div className="card-label">Warning</div>
              <div className="card-desc">Reorder within 14 days</div>
            </div>
            <div className="card summary-card ok-card">
              <div className="card-number">{totalProducts - summary.critical - summary.urgent - summary.warning}</div>
              <div className="card-label">OK</div>
              <div className="card-desc">Well stocked</div>
            </div>
          </div>

          {/* Controls */}
          <div className="controls">
            <input
              type="text"
              className="search-input"
              placeholder="Search products..."
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
            <select
              className="sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="urgency">Sort by Urgency</option>
              <option value="stockout">Sort by Stockout Date</option>
              <option value="growth">Sort by YOY Growth</option>
              <option value="velocity">Sort by Velocity</option>
            </select>
          </div>

          {/* Product Table */}
          <div className="card table-card">
            <table className="forecast-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Inventory</th>
                  <th>Velocity</th>
                  <th>YOY Growth</th>
                  <th>Stockout</th>
                  <th>Reorder By</th>
                  <th>Order Qty</th>
                  <th>Lead Time</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((f: any) => (
                  <tr key={f.productId} className={`row-${f.urgency.toLowerCase()}`}>
                    <td>
                      <div className="product-name">{f.title}</div>
                      <div className="product-vendor">{f.vendor}</div>
                    </td>
                    <td className="num">{f.currentInventory.toLocaleString()}</td>
                    <td className="num">{f.velocityWeighted} /day</td>
                    <td className="num">
                      {f.yoyGrowthRate !== null ? (
                        <span className={f.yoyGrowthRate >= 0 ? "growth-pos" : "growth-neg"}>
                          {f.yoyGrowthRate >= 0 ? "+" : ""}{(f.yoyGrowthRate * 100).toFixed(1)}%
                        </span>
                      ) : (
                        <span className="na">N/A</span>
                      )}
                    </td>
                    <td className="num">
                      {f.daysUntilStockout !== null ? (
                        <span>
                          {f.daysUntilStockout}d
                          <span className="date-detail">{formatDate(f.estimatedStockoutDate)}</span>
                        </span>
                      ) : "—"}
                    </td>
                    <td className="num">
                      {f.reorderDate ? (
                        <span>
                          {f.daysUntilReorder !== null && f.daysUntilReorder <= 0
                            ? <strong className="overdue">OVERDUE</strong>
                            : formatDate(f.reorderDate)
                          }
                        </span>
                      ) : "—"}
                    </td>
                    <td className="num">{f.suggestedReorderQty > 0 ? f.suggestedReorderQty.toLocaleString() : "—"}</td>
                    <td className="num">{f.leadTimeDaysUsed}d + {f.safetyStockDaysUsed}d safety</td>
                    <td>
                      <span className={`badge badge-${f.urgency.toLowerCase()}`}>
                        {f.urgency}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <footer className="footer">
            <p>Forecast computed {new Date().toLocaleDateString()} using weighted velocity (7-day half-life) and growth-adjusted stockout formula</p>
          </footer>
        </div>
      </body>
    </html>
  );
}

function formatDate(d: string | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const STYLES = `
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif;
    background: #f6f6f7;
    color: #1a1a1a;
    line-height: 1.5;
  }
  .container { max-width: 1400px; margin: 0 auto; padding: 24px; }
  .header { margin-bottom: 24px; }
  .header h1 { font-size: 28px; font-weight: 700; color: #1a1a1a; }
  .subtitle { color: #6d7175; font-size: 14px; }

  .summary-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 16px;
    margin-bottom: 24px;
  }
  .card {
    background: white;
    border-radius: 12px;
    padding: 20px;
    box-shadow: 0 1px 3px rgba(0,0,0,0.08);
  }
  .summary-card { text-align: center; }
  .card-number { font-size: 36px; font-weight: 700; }
  .card-label { font-size: 14px; font-weight: 600; margin-top: 4px; }
  .card-desc { font-size: 12px; color: #6d7175; margin-top: 2px; }

  .critical-card { border-left: 4px solid #d72c0d; }
  .critical-card .card-number { color: #d72c0d; }
  .urgent-card { border-left: 4px solid #ffc453; }
  .urgent-card .card-number { color: #b98900; }
  .warning-card { border-left: 4px solid #ffb800; }
  .warning-card .card-number { color: #916a00; }
  .ok-card { border-left: 4px solid #008060; }
  .ok-card .card-number { color: #008060; }

  .controls {
    display: flex;
    gap: 12px;
    margin-bottom: 16px;
  }
  .search-input {
    flex: 1;
    padding: 10px 14px;
    border: 1px solid #c9cccf;
    border-radius: 8px;
    font-size: 14px;
    outline: none;
    transition: border-color 0.15s;
  }
  .search-input:focus { border-color: #008060; }
  .sort-select {
    padding: 10px 14px;
    border: 1px solid #c9cccf;
    border-radius: 8px;
    font-size: 14px;
    background: white;
    cursor: pointer;
  }

  .table-card { padding: 0; overflow-x: auto; }
  .forecast-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  .forecast-table th {
    background: #f6f6f7;
    padding: 12px 16px;
    text-align: left;
    font-weight: 600;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #6d7175;
    border-bottom: 1px solid #e1e3e5;
    white-space: nowrap;
  }
  .forecast-table td {
    padding: 14px 16px;
    border-bottom: 1px solid #f1f2f3;
    vertical-align: middle;
  }
  .forecast-table tr:hover { background: #f9fafb; }

  .product-name { font-weight: 600; color: #1a1a1a; }
  .product-vendor { font-size: 12px; color: #6d7175; }
  .num { white-space: nowrap; }
  .date-detail { display: block; font-size: 11px; color: #6d7175; }

  .growth-pos { color: #008060; font-weight: 600; }
  .growth-neg { color: #d72c0d; font-weight: 600; }
  .na { color: #8c9196; }
  .overdue { color: #d72c0d; }

  .badge {
    display: inline-block;
    padding: 3px 10px;
    border-radius: 20px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  .badge-critical { background: #fde8e8; color: #d72c0d; }
  .badge-urgent { background: #fff5e6; color: #b98900; }
  .badge-warning { background: #fff8e6; color: #916a00; }
  .badge-ok { background: #e3f1eb; color: #008060; }
  .badge-unknown { background: #f1f2f3; color: #6d7175; }

  .row-critical { background: #fef6f6; }
  .row-urgent { background: #fffcf5; }

  .footer {
    margin-top: 24px;
    text-align: center;
    color: #8c9196;
    font-size: 12px;
  }

  @media (max-width: 768px) {
    .summary-grid { grid-template-columns: repeat(2, 1fr); }
    .controls { flex-direction: column; }
  }
`;
