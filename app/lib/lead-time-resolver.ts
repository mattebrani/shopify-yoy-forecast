import type { LeadTimeResolution } from "~/types/forecast";
import prisma from "~/db.server";

/**
 * Resolves lead time using a cascading lookup:
 *   1. Product-level override
 *   2. Vendor-level default
 *   3. Global shop default
 */
export async function resolveLeadTime(
  productId: string,
  vendor: string | null,
  shopDomain: string
): Promise<LeadTimeResolution> {
  // 1. Product-level override
  const productConfig = await prisma.leadTimeConfig.findUnique({
    where: { productId },
  });

  if (productConfig) {
    return {
      leadTimeDays: productConfig.leadTimeDays,
      safetyStockDays: productConfig.safetyStockDays,
      source: "product",
    };
  }

  // 2. Vendor-level default
  if (vendor) {
    const vendorConfig = await prisma.leadTimeConfig.findFirst({
      where: { vendor, productId: null },
    });

    if (vendorConfig) {
      return {
        leadTimeDays: vendorConfig.leadTimeDays,
        safetyStockDays: vendorConfig.safetyStockDays,
        source: "vendor",
      };
    }
  }

  // 3. Global shop default
  const settings = await prisma.shopSettings.findUnique({
    where: { shopDomain },
  });

  return {
    leadTimeDays: settings?.defaultLeadTimeDays ?? 14,
    safetyStockDays: settings?.defaultSafetyStockDays ?? 7,
    source: "global",
  };
}

/**
 * Batch-resolve lead times for multiple products (avoids N+1 queries).
 */
export async function resolveLeadTimeBatch(
  products: Array<{ id: string; vendor: string | null }>,
  shopDomain: string
): Promise<Map<string, LeadTimeResolution>> {
  const result = new Map<string, LeadTimeResolution>();

  // Fetch all product-level configs in one query
  const productIds = products.map((p) => p.id);
  const productConfigs = await prisma.leadTimeConfig.findMany({
    where: { productId: { in: productIds } },
  });
  const productConfigMap = new Map(
    productConfigs.map((c) => [c.productId, c])
  );

  // Fetch all vendor-level configs in one query
  const vendors = [...new Set(products.map((p) => p.vendor).filter(Boolean))] as string[];
  const vendorConfigs = await prisma.leadTimeConfig.findMany({
    where: { vendor: { in: vendors }, productId: null },
  });
  const vendorConfigMap = new Map(
    vendorConfigs.map((c) => [c.vendor!, c])
  );

  // Fetch global default
  const settings = await prisma.shopSettings.findUnique({
    where: { shopDomain },
  });
  const globalDefault: LeadTimeResolution = {
    leadTimeDays: settings?.defaultLeadTimeDays ?? 14,
    safetyStockDays: settings?.defaultSafetyStockDays ?? 7,
    source: "global",
  };

  // Resolve each product
  for (const product of products) {
    const productConfig = productConfigMap.get(product.id);
    if (productConfig) {
      result.set(product.id, {
        leadTimeDays: productConfig.leadTimeDays,
        safetyStockDays: productConfig.safetyStockDays,
        source: "product",
      });
      continue;
    }

    if (product.vendor) {
      const vendorConfig = vendorConfigMap.get(product.vendor);
      if (vendorConfig) {
        result.set(product.id, {
          leadTimeDays: vendorConfig.leadTimeDays,
          safetyStockDays: vendorConfig.safetyStockDays,
          source: "vendor",
        });
        continue;
      }
    }

    result.set(product.id, globalDefault);
  }

  return result;
}
