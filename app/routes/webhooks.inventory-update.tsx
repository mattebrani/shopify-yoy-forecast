import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "~/shopify.server";
import { handleInventoryUpdate } from "~/lib/shopify-sync";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { payload } = await authenticate.webhook(request);
  await handleInventoryUpdate(payload);
  return new Response(null, { status: 200 });
};
