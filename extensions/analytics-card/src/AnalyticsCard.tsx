import { useEffect, useState } from "react";
import {
  reactExtension,
  useApi,
  AdminBlock,
  BlockStack,
  InlineStack,
  Text,
  Badge,
  Divider,
  Link,
  ProgressBar,
  Icon,
} from "@shopify/ui-extensions-react/admin";

interface ForecastSummary {
  critical: number;
  urgent: number;
  warning: number;
}

interface ForecastItem {
  productId: string;
  title: string;
  vendor: string | null;
  currentInventory: number;
  velocityWeighted: number;
  yoyGrowthRate: number | null;
  yoyDataQuality: string;
  estimatedStockoutDate: string | null;
  reorderDate: string | null;
  daysUntilStockout: number | null;
  daysUntilReorder: number | null;
  suggestedReorderQty: number;
  urgency: "CRITICAL" | "URGENT" | "WARNING" | "UNKNOWN" | "OK";
}

interface ForecastResponse {
  forecasts: ForecastItem[];
  totalProducts: number;
  summary: ForecastSummary;
  needsSync: boolean;
}

export default reactExtension(
  "admin.analytics.card.render",
  () => <AnalyticsCard />
);

function AnalyticsCard() {
  const { data: sessionToken } = useApi<"admin.analytics.card.render">();
  const [forecastData, setForecastData] = useState<ForecastResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchForecasts() {
      try {
        const response = await fetch("/api/forecast?limit=10&sort=urgency", {
          headers: {
            "Content-Type": "application/json",
          },
        });

        if (!response.ok) throw new Error("Failed to fetch forecasts");

        const data: ForecastResponse = await response.json();
        setForecastData(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unknown error");
      } finally {
        setLoading(false);
      }
    }

    fetchForecasts();
  }, []);

  if (loading) {
    return (
      <AdminBlock title="Inventory Forecast">
        <Text>Loading forecast data...</Text>
      </AdminBlock>
    );
  }

  if (error) {
    return (
      <AdminBlock title="Inventory Forecast">
        <Text appearance="critical">Error: {error}</Text>
      </AdminBlock>
    );
  }

  if (!forecastData || forecastData.needsSync) {
    return (
      <AdminBlock title="Inventory Forecast">
        <BlockStack spacing="base">
          <Text>No forecast data available.</Text>
          <Link url="/app">Open app to sync data</Link>
        </BlockStack>
      </AdminBlock>
    );
  }

  const { forecasts, totalProducts, summary } = forecastData;

  return (
    <AdminBlock title="Inventory Forecast">
      <BlockStack spacing="base">
        {/* Summary Row */}
        <InlineStack spacing="loose" inlineAlignment="start">
          <BlockStack spacing="extraTight">
            <Text appearance="critical" size="large" emphasis="bold">
              {summary.critical}
            </Text>
            <Text appearance="subdued" size="small">Critical</Text>
          </BlockStack>

          <BlockStack spacing="extraTight">
            <Text size="large" emphasis="bold">
              {summary.urgent}
            </Text>
            <Text appearance="subdued" size="small">Urgent</Text>
          </BlockStack>

          <BlockStack spacing="extraTight">
            <Text size="large" emphasis="bold">
              {summary.warning}
            </Text>
            <Text appearance="subdued" size="small">Warning</Text>
          </BlockStack>

          <BlockStack spacing="extraTight">
            <Text size="large" emphasis="bold">
              {totalProducts}
            </Text>
            <Text appearance="subdued" size="small">Total</Text>
          </BlockStack>
        </InlineStack>

        <Divider />

        {/* Product List (top 10 by urgency) */}
        <Text emphasis="bold" size="small">
          Products Requiring Attention
        </Text>

        {forecasts.length === 0 ? (
          <Text appearance="subdued">All products are well-stocked.</Text>
        ) : (
          <BlockStack spacing="tight">
            {forecasts.map((f) => (
              <ForecastRow key={f.productId} forecast={f} />
            ))}
          </BlockStack>
        )}

        <Divider />

        <Link url="/app">View All Products</Link>
      </BlockStack>
    </AdminBlock>
  );
}

function ForecastRow({ forecast: f }: { forecast: ForecastItem }) {
  const growthStr = f.yoyGrowthRate !== null
    ? `${f.yoyGrowthRate >= 0 ? "+" : ""}${(f.yoyGrowthRate * 100).toFixed(1)}%`
    : "N/A";

  const stockoutStr = f.daysUntilStockout !== null
    ? `${f.daysUntilStockout}d`
    : "--";

  const reorderStr = f.reorderDate
    ? formatShortDate(f.reorderDate)
    : "--";

  const urgencyAppearance = {
    CRITICAL: "critical" as const,
    URGENT: "warning" as const,
    WARNING: "warning" as const,
    UNKNOWN: "subdued" as const,
    OK: "success" as const,
  };

  return (
    <BlockStack spacing="extraTight">
      <InlineStack spacing="tight" inlineAlignment="space-between">
        <Text emphasis="bold" size="small">{truncate(f.title, 30)}</Text>
        <Badge tone={urgencyAppearance[f.urgency]}>
          {f.urgency}
        </Badge>
      </InlineStack>

      <InlineStack spacing="loose">
        <Text appearance="subdued" size="extraSmall">
          Stock: {f.currentInventory}
        </Text>
        <Text appearance="subdued" size="extraSmall">
          Vel: {f.velocityWeighted}/day
        </Text>
        <Text appearance="subdued" size="extraSmall">
          YOY: {growthStr}
        </Text>
        <Text appearance="subdued" size="extraSmall">
          Stockout: {stockoutStr}
        </Text>
        <Text appearance="subdued" size="extraSmall">
          Reorder: {reorderStr}
        </Text>
      </InlineStack>
    </BlockStack>
  );
}

function truncate(str: string, len: number): string {
  return str.length > len ? str.slice(0, len - 1) + "..." : str;
}

function formatShortDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
