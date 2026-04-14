import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const SHOP_DOMAIN = "heavenly-tea-leaves.myshopify.com";

// Heavenly Tea Leaves products
const products = [
  { id: "gid://shopify/Product/1001", title: "Organic Earl Grey", vendor: "Heavenly Tea Leaves", inventory: 245 },
  { id: "gid://shopify/Product/1002", title: "Organic English Breakfast", vendor: "Heavenly Tea Leaves", inventory: 180 },
  { id: "gid://shopify/Product/1003", title: "Organic Jasmine Green", vendor: "Heavenly Tea Leaves", inventory: 62 },
  { id: "gid://shopify/Product/1004", title: "Organic Lemon Ginger", vendor: "Heavenly Tea Leaves", inventory: 18 },
  { id: "gid://shopify/Product/1005", title: "Organic Peppermint", vendor: "Heavenly Tea Leaves", inventory: 310 },
  { id: "gid://shopify/Product/1006", title: "Ceremonial Matcha", vendor: "Heavenly Tea Leaves", inventory: 8 },
  { id: "gid://shopify/Product/1007", title: "Chamomile Herbal", vendor: "Heavenly Tea Leaves", inventory: 150 },
  { id: "gid://shopify/Product/1008", title: "Turmeric Ginger Wellness", vendor: "Heavenly Tea Leaves", inventory: 95 },
  { id: "gid://shopify/Product/1009", title: "Lavender Calm Blend", vendor: "Heavenly Tea Leaves", inventory: 42 },
  { id: "gid://shopify/Product/1010", title: "Chai Spice Black Tea", vendor: "Heavenly Tea Leaves", inventory: 200 },
  { id: "gid://shopify/Product/1011", title: "Hibiscus Berry Herbal", vendor: "Heavenly Tea Leaves", inventory: 130 },
  { id: "gid://shopify/Product/1012", title: "Oolong Traditional", vendor: "Heavenly Tea Leaves", inventory: 75 },
];

// Velocity profiles (units/day base rate for 2024, and growth factor for 2025)
const profiles: Record<string, { base2024: number; growthFactor: number; seasonalPeak?: number[] }> = {
  "gid://shopify/Product/1001": { base2024: 4.2, growthFactor: 1.35 },                        // Earl Grey: strong growth
  "gid://shopify/Product/1002": { base2024: 3.8, growthFactor: 1.20 },                        // English Breakfast: steady
  "gid://shopify/Product/1003": { base2024: 2.5, growthFactor: 1.45 },                        // Jasmine Green: fast growth
  "gid://shopify/Product/1004": { base2024: 3.0, growthFactor: 1.55, seasonalPeak: [10, 11, 12, 1, 2] }, // Lemon Ginger: winter peak, very fast growth
  "gid://shopify/Product/1005": { base2024: 2.8, growthFactor: 1.10 },                        // Peppermint: slow growth
  "gid://shopify/Product/1006": { base2024: 1.8, growthFactor: 1.70 },                        // Matcha: exploding growth
  "gid://shopify/Product/1007": { base2024: 2.2, growthFactor: 1.15 },                        // Chamomile: stable
  "gid://shopify/Product/1008": { base2024: 1.5, growthFactor: 1.40, seasonalPeak: [10, 11, 12, 1] }, // Turmeric: winter wellness
  "gid://shopify/Product/1009": { base2024: 1.0, growthFactor: 1.25 },                        // Lavender: moderate growth
  "gid://shopify/Product/1010": { base2024: 3.5, growthFactor: 1.30, seasonalPeak: [9, 10, 11, 12, 1, 2] }, // Chai: fall/winter
  "gid://shopify/Product/1011": { base2024: 1.8, growthFactor: 0.85 },                        // Hibiscus: declining
  "gid://shopify/Product/1012": { base2024: 0.8, growthFactor: 1.05 },                        // Oolong: flat
};

function generateDailySales(
  productId: string,
  startDate: Date,
  endDate: Date
): Array<{ date: Date; unitsSold: number; revenue: number }> {
  const profile = profiles[productId];
  if (!profile) return [];

  const sales: Array<{ date: Date; unitsSold: number; revenue: number }> = [];
  const pricePerUnit = 12 + Math.random() * 20; // $12-$32 per unit

  const current = new Date(startDate);
  while (current <= endDate) {
    const year = current.getFullYear();
    const month = current.getMonth() + 1;
    const dayOfWeek = current.getDay();

    // Base rate scaled by year
    let rate = profile.base2024;
    if (year === 2025 || year === 2026) {
      rate = profile.base2024 * profile.growthFactor;
    }

    // Seasonal adjustment
    if (profile.seasonalPeak) {
      rate *= profile.seasonalPeak.includes(month) ? 1.6 : 0.7;
    }

    // Weekend bump (people browse/buy more on weekends)
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      rate *= 1.3;
    }

    // Add noise
    const noise = 0.5 + Math.random() * 1.0; // 50%-150% of base
    const unitsSold = Math.max(0, Math.round(rate * noise));

    if (unitsSold > 0) {
      sales.push({
        date: new Date(current.getFullYear(), current.getMonth(), current.getDate()),
        unitsSold,
        revenue: Math.round(unitsSold * pricePerUnit * 100) / 100,
      });
    }

    current.setDate(current.getDate() + 1);
  }

  return sales;
}

async function seed() {
  console.log("Seeding database...");

  // Clear existing data
  await prisma.forecast.deleteMany();
  await prisma.dailySalesAggregate.deleteMany();
  await prisma.leadTimeConfig.deleteMany();
  await prisma.product.deleteMany();
  await prisma.shopSettings.deleteMany();

  // Create shop settings
  await prisma.shopSettings.create({
    data: {
      shopDomain: SHOP_DOMAIN,
      defaultLeadTimeDays: 14,
      defaultSafetyStockDays: 7,
      velocityWindowDays: 30,
      yoyComparisonMode: "calendar_month",
      lastFullSyncAt: new Date(),
    },
  });

  // Create products and sales data
  const startDate = new Date(2024, 0, 1); // Jan 1, 2024
  const endDate = new Date(2026, 3, 13);   // Apr 13, 2026

  for (const p of products) {
    await prisma.product.create({
      data: {
        id: p.id,
        shopDomain: SHOP_DOMAIN,
        title: p.title,
        vendor: p.vendor,
        currentInventory: p.inventory,
        status: "active",
        firstSeenAt: startDate,
        lastSyncedAt: new Date(),
      },
    });

    const dailySales = generateDailySales(p.id, startDate, endDate);
    console.log(`  ${p.title}: ${dailySales.length} daily records`);

    // Batch insert in chunks
    const chunkSize = 100;
    for (let i = 0; i < dailySales.length; i += chunkSize) {
      const chunk = dailySales.slice(i, i + chunkSize);
      await prisma.dailySalesAggregate.createMany({
        data: chunk.map((s) => ({
          productId: p.id,
          date: s.date,
          unitsSold: s.unitsSold,
          revenue: s.revenue,
          orderCount: Math.ceil(s.unitsSold / 2),
        })),
      });
    }
  }

  // Add some vendor-level lead time configs
  await prisma.leadTimeConfig.create({
    data: {
      vendor: "Heavenly Tea Leaves",
      leadTimeDays: 21,
      safetyStockDays: 10,
    },
  });

  // Add product-level override for Matcha (longer lead time from Japan)
  await prisma.leadTimeConfig.create({
    data: {
      productId: "gid://shopify/Product/1006",
      leadTimeDays: 45,
      safetyStockDays: 14,
    },
  });

  console.log("\nSeed complete!");
  console.log(`  Products: ${products.length}`);
  console.log(`  Shop: ${SHOP_DOMAIN}`);
}

seed()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
