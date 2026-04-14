import type { AdminApiContext } from "@shopify/shopify-app-remix/server";
import prisma from "~/db.server";

// ─── Types ───────────────────────────────────────────────────────────────────

interface LineItemNode {
  quantity: number;
  product: { id: string; title: string; vendor: string } | null;
  variant: { id: string; inventoryItem: { id: string } } | null;
  originalTotalSet: { shopMoney: { amount: string } };
}

interface OrderNode {
  id: string;
  createdAt: string;
  cancelledAt: string | null;
  lineItems: { edges: Array<{ node: LineItemNode }> };
}

// ─── Order Sync ──────────────────────────────────────────────────────────────

const ORDERS_QUERY = `#graphql
  query OrdersSync($cursor: String, $query: String) {
    orders(first: 50, after: $cursor, query: $query, sortKey: CREATED_AT) {
      edges {
        node {
          id
          createdAt
          cancelledAt
          lineItems(first: 50) {
            edges {
              node {
                quantity
                product {
                  id
                  title
                  vendor
                }
                variant {
                  id
                  inventoryItem {
                    id
                  }
                }
                originalTotalSet {
                  shopMoney {
                    amount
                  }
                }
              }
            }
          }
        }
        cursor
      }
      pageInfo {
        hasNextPage
      }
    }
  }
`;

/**
 * Syncs orders from Shopify and aggregates into DailySalesAggregate rows.
 * On first run, fetches all paid orders. On subsequent runs, fetches only
 * orders updated since the last sync.
 */
export async function syncOrders(
  admin: AdminApiContext,
  shopDomain: string
): Promise<{ ordersProcessed: number; productsUpdated: number }> {
  const settings = await prisma.shopSettings.upsert({
    where: { shopDomain },
    create: { shopDomain },
    update: {},
  });

  const queryFilter = settings.lastFullSyncAt
    ? `financial_status:paid updated_at:>'${settings.lastFullSyncAt.toISOString()}'`
    : "financial_status:paid";

  let cursor: string | null = null;
  let hasNextPage = true;
  let ordersProcessed = 0;
  const productsUpdated = new Set<string>();

  while (hasNextPage) {
    const response = await admin.graphql(ORDERS_QUERY, {
      variables: { cursor, query: queryFilter },
    });
    const data = await response.json();
    const orders = data.data?.orders;

    if (!orders) break;

    for (const edge of orders.edges) {
      const order: OrderNode = edge.node;
      cursor = edge.cursor;

      // Skip cancelled orders
      if (order.cancelledAt) continue;

      const orderDate = new Date(order.createdAt);
      const dateOnly = new Date(
        orderDate.getFullYear(),
        orderDate.getMonth(),
        orderDate.getDate()
      );

      for (const lineEdge of order.lineItems.edges) {
        const item = lineEdge.node;
        if (!item.product) continue;

        const productId = item.product.id;

        // Upsert the product
        await prisma.product.upsert({
          where: { id: productId },
          create: {
            id: productId,
            title: item.product.title,
            vendor: item.product.vendor || null,
            shopifyVariantId: item.variant?.id || null,
            inventoryItemId: item.variant?.inventoryItem?.id || null,
            firstSeenAt: dateOnly,
          },
          update: {
            title: item.product.title,
            vendor: item.product.vendor || null,
            lastSyncedAt: new Date(),
          },
        });

        // Upsert the daily sales aggregate
        const existing = await prisma.dailySalesAggregate.findUnique({
          where: {
            productId_date: { productId, date: dateOnly },
          },
        });

        if (existing) {
          await prisma.dailySalesAggregate.update({
            where: { id: existing.id },
            data: {
              unitsSold: existing.unitsSold + item.quantity,
              revenue: existing.revenue + parseFloat(item.originalTotalSet.shopMoney.amount),
              orderCount: existing.orderCount + 1,
            },
          });
        } else {
          await prisma.dailySalesAggregate.create({
            data: {
              productId,
              date: dateOnly,
              unitsSold: item.quantity,
              revenue: parseFloat(item.originalTotalSet.shopMoney.amount),
              orderCount: 1,
            },
          });
        }

        productsUpdated.add(productId);
      }

      ordersProcessed++;
    }

    hasNextPage = orders.pageInfo.hasNextPage;
  }

  // Update sync cursor
  await prisma.shopSettings.update({
    where: { shopDomain },
    data: {
      lastFullSyncAt: new Date(),
      syncCursor: cursor,
    },
  });

  return { ordersProcessed, productsUpdated: productsUpdated.size };
}

// ─── Inventory Sync ──────────────────────────────────────────────────────────

const INVENTORY_QUERY = `#graphql
  query InventoryLevels($cursor: String) {
    productVariants(first: 50, after: $cursor) {
      edges {
        node {
          id
          product {
            id
          }
          inventoryItem {
            id
            inventoryLevels(first: 10) {
              edges {
                node {
                  quantities(names: ["available"]) {
                    quantity
                  }
                }
              }
            }
          }
        }
        cursor
      }
      pageInfo {
        hasNextPage
      }
    }
  }
`;

/**
 * Fetches current inventory levels for all product variants and updates
 * the Product table with aggregated stock counts.
 */
export async function syncInventoryLevels(
  admin: AdminApiContext
): Promise<{ productsUpdated: number }> {
  let cursor: string | null = null;
  let hasNextPage = true;
  const inventoryByProduct = new Map<string, number>();

  while (hasNextPage) {
    const response = await admin.graphql(INVENTORY_QUERY, {
      variables: { cursor },
    });
    const data = await response.json();
    const variants = data.data?.productVariants;

    if (!variants) break;

    for (const edge of variants.edges) {
      const variant = edge.node;
      cursor = edge.cursor;

      const productId = variant.product.id;
      const levels = variant.inventoryItem?.inventoryLevels?.edges || [];

      let totalAvailable = 0;
      for (const levelEdge of levels) {
        const quantities = levelEdge.node.quantities || [];
        for (const q of quantities) {
          totalAvailable += q.quantity;
        }
      }

      const current = inventoryByProduct.get(productId) || 0;
      inventoryByProduct.set(productId, current + totalAvailable);
    }

    hasNextPage = variants.pageInfo.hasNextPage;
  }

  // Batch update products
  let updated = 0;
  for (const [productId, inventory] of inventoryByProduct) {
    await prisma.product.updateMany({
      where: { id: productId },
      data: {
        currentInventory: inventory,
        lastSyncedAt: new Date(),
      },
    });
    updated++;
  }

  return { productsUpdated: updated };
}

// ─── Webhook Handlers ────────────────────────────────────────────────────────

/**
 * Handle orders/paid webhook: add line items to daily aggregates.
 */
export async function handleOrderPaid(payload: any): Promise<void> {
  const orderDate = new Date(payload.created_at);
  const dateOnly = new Date(
    orderDate.getFullYear(),
    orderDate.getMonth(),
    orderDate.getDate()
  );

  for (const item of payload.line_items || []) {
    if (!item.product_id) continue;

    const productId = `gid://shopify/Product/${item.product_id}`;

    const existing = await prisma.dailySalesAggregate.findUnique({
      where: { productId_date: { productId, date: dateOnly } },
    });

    if (existing) {
      await prisma.dailySalesAggregate.update({
        where: { id: existing.id },
        data: {
          unitsSold: existing.unitsSold + item.quantity,
          revenue: existing.revenue + parseFloat(item.price) * item.quantity,
          orderCount: existing.orderCount + 1,
        },
      });
    } else {
      await prisma.dailySalesAggregate.create({
        data: {
          productId,
          date: dateOnly,
          unitsSold: item.quantity,
          revenue: parseFloat(item.price) * item.quantity,
          orderCount: 1,
        },
      });
    }
  }
}

/**
 * Handle orders/cancelled webhook: subtract line items from daily aggregates.
 */
export async function handleOrderCancelled(payload: any): Promise<void> {
  const orderDate = new Date(payload.created_at);
  const dateOnly = new Date(
    orderDate.getFullYear(),
    orderDate.getMonth(),
    orderDate.getDate()
  );

  for (const item of payload.line_items || []) {
    if (!item.product_id) continue;

    const productId = `gid://shopify/Product/${item.product_id}`;

    const existing = await prisma.dailySalesAggregate.findUnique({
      where: { productId_date: { productId, date: dateOnly } },
    });

    if (existing) {
      await prisma.dailySalesAggregate.update({
        where: { id: existing.id },
        data: {
          unitsSold: Math.max(0, existing.unitsSold - item.quantity),
          revenue: Math.max(
            0,
            existing.revenue - parseFloat(item.price) * item.quantity
          ),
          orderCount: Math.max(0, existing.orderCount - 1),
        },
      });
    }
  }
}

/**
 * Handle inventory_levels/update webhook: update product inventory count.
 */
export async function handleInventoryUpdate(payload: any): Promise<void> {
  const inventoryItemId = `gid://shopify/InventoryItem/${payload.inventory_item_id}`;
  const available = payload.available ?? 0;

  await prisma.product.updateMany({
    where: { inventoryItemId },
    data: {
      currentInventory: available,
      lastSyncedAt: new Date(),
    },
  });
}
