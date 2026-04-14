import { json, type ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "~/shopify.server";
import { syncOrders, syncInventoryLevels } from "~/lib/shopify-sync";

/**
 * POST /api/sync
 *
 * Triggers a full order + inventory sync from Shopify.
 * Body: { type: "orders" | "inventory" | "all" }
 */
export async function action({ request }: ActionFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const shopDomain = session.shop;

  const body = await request.json().catch(() => ({}));
  const syncType = body.type || "all";

  const results: Record<string, any> = {};

  if (syncType === "orders" || syncType === "all") {
    results.orders = await syncOrders(admin, shopDomain);
  }

  if (syncType === "inventory" || syncType === "all") {
    results.inventory = await syncInventoryLevels(admin);
  }

  return json({
    success: true,
    syncType,
    results,
    syncedAt: new Date().toISOString(),
  });
}
