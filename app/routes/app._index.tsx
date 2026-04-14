import { json, type LoaderFunctionArgs } from "@remix-run/node";
import { useLoaderData, useFetcher } from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  IndexTable,
  Text,
  Badge,
  Button,
  ButtonGroup,
  Banner,
  InlineStack,
  BlockStack,
  Box,
  Spinner,
  Select,
  Filters,
} from "@shopify/polaris";
import { useState, useCallback, useEffect } from "react";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";
import { computeProductForecast } from "~/lib/forecast-engine";
import { resolveLeadTimeBatch } from "~/lib/lead-time-resolver";
import type { DailySalesRecord, ProductForecast, UrgencyLevel } from "~/types/forecast";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shopDomain = session.shop;

  const settings = await prisma.shopSettings.findUnique({
    where: { shopDomain },
  });
  const windowDays = settings?.velocityWindowDays ?? 30;

  const products = await prisma.product.findMany({
    where: { status: "active" },
    include: {
      dailySales: { orderBy: { date: "asc" } },
    },
  });

  if (products.length === 0) {
    return json({ forecasts: [], summary: { critical: 0, urgent: 0, warning: 0 }, needsSync: true });
  }

  const leadTimes = await resolveLeadTimeBatch(
    products.map((p) => ({ id: p.id, vendor: p.vendor })),
    shopDomain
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

  // Sort by urgency
  const urgencyOrder: Record<UrgencyLevel, number> = {
    CRITICAL: 0, URGENT: 1, WARNING: 2, UNKNOWN: 3, OK: 4,
  };
  forecasts.sort((a, b) => urgencyOrder[a.urgency] - urgencyOrder[b.urgency]);

  const summary = {
    critical: forecasts.filter((f) => f.urgency === "CRITICAL").length,
    urgent: forecasts.filter((f) => f.urgency === "URGENT").length,
    warning: forecasts.filter((f) => f.urgency === "WARNING").length,
  };

  return json({ forecasts, summary, needsSync: false });
};

export default function Dashboard() {
  const { forecasts, summary, needsSync } = useLoaderData<typeof loader>();
  const syncFetcher = useFetcher();
  const [sortBy, setSortBy] = useState("urgency");
  const [filterQuery, setFilterQuery] = useState("");

  const isSyncing = syncFetcher.state !== "idle";

  const handleSync = () => {
    syncFetcher.submit(
      { type: "all" },
      { method: "POST", action: "/api/sync", encType: "application/json" }
    );
  };

  const filteredForecasts = forecasts.filter((f: ProductForecast) =>
    filterQuery === "" ||
    f.title.toLowerCase().includes(filterQuery.toLowerCase()) ||
    (f.vendor && f.vendor.toLowerCase().includes(filterQuery.toLowerCase()))
  );

  const sortedForecasts = [...filteredForecasts].sort((a: ProductForecast, b: ProductForecast) => {
    if (sortBy === "stockout") return (a.daysUntilStockout ?? 999) - (b.daysUntilStockout ?? 999);
    if (sortBy === "growth") return (b.yoyGrowthRate ?? -999) - (a.yoyGrowthRate ?? -999);
    if (sortBy === "velocity") return b.velocityWeighted - a.velocityWeighted;
    // Default: urgency
    const o: Record<string, number> = { CRITICAL: 0, URGENT: 1, WARNING: 2, UNKNOWN: 3, OK: 4 };
    return (o[a.urgency] ?? 4) - (o[b.urgency] ?? 4);
  });

  return (
    <Page
      title="Inventory Forecast"
      primaryAction={
        <Button onClick={handleSync} loading={isSyncing}>
          {isSyncing ? "Syncing..." : "Sync from Shopify"}
        </Button>
      }
    >
      <BlockStack gap="400">
        {needsSync && (
          <Banner tone="warning" title="No data yet">
            Click "Sync from Shopify" to pull your order and inventory data, or import a CSV.
          </Banner>
        )}

        {/* Summary cards */}
        <Layout>
          <Layout.Section variant="oneThird">
            <Card>
              <BlockStack gap="200">
                <Text as="h3" variant="headingSm">Critical</Text>
                <Text as="p" variant="headingXl" tone="critical">
                  {summary.critical}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">Past reorder date</Text>
              </BlockStack>
            </Card>
          </Layout.Section>
          <Layout.Section variant="oneThird">
            <Card>
              <BlockStack gap="200">
                <Text as="h3" variant="headingSm">Urgent</Text>
                <Text as="p" variant="headingXl" tone="caution">
                  {summary.urgent}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">Reorder within 7 days</Text>
              </BlockStack>
            </Card>
          </Layout.Section>
          <Layout.Section variant="oneThird">
            <Card>
              <BlockStack gap="200">
                <Text as="h3" variant="headingSm">Warning</Text>
                <Text as="p" variant="headingXl">
                  {summary.warning}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">Reorder within 14 days</Text>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>

        {/* Filters and sort */}
        <Card>
          <BlockStack gap="300">
            <InlineStack gap="300" align="space-between">
              <Box width="300px">
                <Filters
                  queryValue={filterQuery}
                  queryPlaceholder="Search products..."
                  onQueryChange={setFilterQuery}
                  onQueryClear={() => setFilterQuery("")}
                  onClearAll={() => setFilterQuery("")}
                  filters={[]}
                />
              </Box>
              <Select
                label="Sort by"
                labelInline
                options={[
                  { label: "Urgency", value: "urgency" },
                  { label: "Stockout Date", value: "stockout" },
                  { label: "YOY Growth", value: "growth" },
                  { label: "Velocity", value: "velocity" },
                ]}
                value={sortBy}
                onChange={setSortBy}
              />
            </InlineStack>

            {/* Product table */}
            <IndexTable
              resourceName={{ singular: "product", plural: "products" }}
              itemCount={sortedForecasts.length}
              headings={[
                { title: "Product" },
                { title: "Vendor" },
                { title: "Inventory" },
                { title: "Velocity (units/day)" },
                { title: "YOY Growth" },
                { title: "Stockout Date" },
                { title: "Reorder Date" },
                { title: "Reorder Qty" },
                { title: "Status" },
              ]}
              selectable={false}
            >
              {sortedForecasts.map((f: ProductForecast, idx: number) => (
                <IndexTable.Row
                  id={f.productId}
                  key={f.productId}
                  position={idx}
                >
                  <IndexTable.Cell>
                    <Text as="span" fontWeight="semibold">{f.title}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span" tone="subdued">{f.vendor || "—"}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span">{f.currentInventory.toLocaleString()}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span">{f.velocityWeighted}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    {formatGrowth(f.yoyGrowthRate, f.yoyDataQuality)}
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    {f.estimatedStockoutDate
                      ? formatDate(f.estimatedStockoutDate)
                      : "—"}
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    {f.reorderDate ? formatDate(f.reorderDate) : "—"}
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span">{f.suggestedReorderQty > 0 ? f.suggestedReorderQty.toLocaleString() : "—"}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <UrgencyBadge urgency={f.urgency} />
                  </IndexTable.Cell>
                </IndexTable.Row>
              ))}
            </IndexTable>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}

// ─── Components ──────────────────────────────────────────────────────────────

function UrgencyBadge({ urgency }: { urgency: UrgencyLevel }) {
  switch (urgency) {
    case "CRITICAL":
      return <Badge tone="critical">Critical</Badge>;
    case "URGENT":
      return <Badge tone="warning">Urgent</Badge>;
    case "WARNING":
      return <Badge tone="attention">Warning</Badge>;
    case "UNKNOWN":
      return <Badge>Unknown</Badge>;
    case "OK":
      return <Badge tone="success">OK</Badge>;
  }
}

function formatGrowth(rate: number | null, quality: string): React.ReactNode {
  if (rate === null) {
    return (
      <Text as="span" tone="subdued">
        {quality === "insufficient" ? "N/A" : "New"}
      </Text>
    );
  }
  const pct = (rate * 100).toFixed(1);
  const sign = rate >= 0 ? "+" : "";
  const tone = rate >= 0 ? "success" : "critical";
  const suffix = quality === "mom_annualized" ? " (est)" : "";
  return (
    <Text as="span" tone={tone as any}>
      {sign}{pct}%{suffix}
    </Text>
  );
}

function formatDate(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
