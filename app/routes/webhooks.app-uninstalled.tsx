import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await authenticate.webhook(request);

  // Clean up shop data on uninstall
  await prisma.shopSettings.deleteMany({ where: { shopDomain: shop } });

  return new Response(null, { status: 200 });
};
