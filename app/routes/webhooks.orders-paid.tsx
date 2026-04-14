import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "~/shopify.server";
import { handleOrderPaid } from "~/lib/shopify-sync";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { payload } = await authenticate.webhook(request);
  await handleOrderPaid(payload);
  return new Response(null, { status: 200 });
};
