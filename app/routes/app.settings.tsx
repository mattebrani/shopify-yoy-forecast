import {
  json,
  type LoaderFunctionArgs,
  type ActionFunctionArgs,
} from "@remix-run/node";
import { useLoaderData, useSubmit, useNavigation } from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  FormLayout,
  TextField,
  Select,
  Button,
  BlockStack,
  Text,
  InlineStack,
  Banner,
  IndexTable,
  Modal,
  Box,
} from "@shopify/polaris";
import { useState, useCallback } from "react";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shopDomain = session.shop;

  const settings = await prisma.shopSettings.upsert({
    where: { shopDomain },
    create: { shopDomain },
    update: {},
  });

  const vendorConfigs = await prisma.leadTimeConfig.findMany({
    where: { productId: null, vendor: { not: null } },
    orderBy: { vendor: "asc" },
  });

  const productConfigs = await prisma.leadTimeConfig.findMany({
    where: { productId: { not: null } },
    include: { product: { select: { title: true } } },
    orderBy: { productId: "asc" },
  });

  const vendors = await prisma.product.findMany({
    where: { vendor: { not: null }, status: "active" },
    select: { vendor: true },
    distinct: ["vendor"],
  });

  return json({
    settings,
    vendorConfigs,
    productConfigs,
    availableVendors: vendors.map((v) => v.vendor!),
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shopDomain = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent") as string;

  if (intent === "save_global") {
    await prisma.shopSettings.upsert({
      where: { shopDomain },
      create: {
        shopDomain,
        defaultLeadTimeDays: parseInt(formData.get("defaultLeadTimeDays") as string) || 14,
        defaultSafetyStockDays: parseInt(formData.get("defaultSafetyStockDays") as string) || 7,
        velocityWindowDays: parseInt(formData.get("velocityWindowDays") as string) || 30,
        yoyComparisonMode: (formData.get("yoyComparisonMode") as string) || "calendar_month",
      },
      update: {
        defaultLeadTimeDays: parseInt(formData.get("defaultLeadTimeDays") as string) || 14,
        defaultSafetyStockDays: parseInt(formData.get("defaultSafetyStockDays") as string) || 7,
        velocityWindowDays: parseInt(formData.get("velocityWindowDays") as string) || 30,
        yoyComparisonMode: (formData.get("yoyComparisonMode") as string) || "calendar_month",
      },
    });
    return json({ success: true, message: "Global settings saved" });
  }

  if (intent === "save_vendor") {
    const vendor = formData.get("vendor") as string;
    const leadTimeDays = parseInt(formData.get("leadTimeDays") as string) || 14;
    const safetyStockDays = parseInt(formData.get("safetyStockDays") as string) || 7;

    // Upsert vendor config
    const existing = await prisma.leadTimeConfig.findFirst({
      where: { vendor, productId: null },
    });

    if (existing) {
      await prisma.leadTimeConfig.update({
        where: { id: existing.id },
        data: { leadTimeDays, safetyStockDays },
      });
    } else {
      await prisma.leadTimeConfig.create({
        data: { vendor, leadTimeDays, safetyStockDays },
      });
    }

    return json({ success: true, message: `Vendor "${vendor}" lead time saved` });
  }

  if (intent === "delete_vendor") {
    const configId = parseInt(formData.get("configId") as string);
    await prisma.leadTimeConfig.delete({ where: { id: configId } });
    return json({ success: true, message: "Vendor lead time removed" });
  }

  if (intent === "save_product") {
    const productId = formData.get("productId") as string;
    const leadTimeDays = parseInt(formData.get("leadTimeDays") as string) || 14;
    const safetyStockDays = parseInt(formData.get("safetyStockDays") as string) || 7;

    await prisma.leadTimeConfig.upsert({
      where: { productId },
      create: { productId, leadTimeDays, safetyStockDays },
      update: { leadTimeDays, safetyStockDays },
    });

    return json({ success: true, message: "Product lead time saved" });
  }

  if (intent === "delete_product") {
    const productId = formData.get("productId") as string;
    await prisma.leadTimeConfig.deleteMany({ where: { productId } });
    return json({ success: true, message: "Product lead time override removed" });
  }

  return json({ success: false, message: "Unknown action" }, { status: 400 });
};

export default function Settings() {
  const {
    settings,
    vendorConfigs,
    productConfigs,
    availableVendors,
  } = useLoaderData<typeof loader>();
  const submit = useSubmit();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  // Global settings state
  const [leadTimeDays, setLeadTimeDays] = useState(String(settings.defaultLeadTimeDays));
  const [safetyStockDays, setSafetyStockDays] = useState(String(settings.defaultSafetyStockDays));
  const [velocityWindow, setVelocityWindow] = useState(String(settings.velocityWindowDays));
  const [yoyMode, setYoyMode] = useState(settings.yoyComparisonMode);

  // Vendor form state
  const [newVendor, setNewVendor] = useState("");
  const [newVendorLead, setNewVendorLead] = useState("14");
  const [newVendorSafety, setNewVendorSafety] = useState("7");

  const handleSaveGlobal = () => {
    const formData = new FormData();
    formData.set("intent", "save_global");
    formData.set("defaultLeadTimeDays", leadTimeDays);
    formData.set("defaultSafetyStockDays", safetyStockDays);
    formData.set("velocityWindowDays", velocityWindow);
    formData.set("yoyComparisonMode", yoyMode);
    submit(formData, { method: "POST" });
  };

  const handleSaveVendor = () => {
    if (!newVendor) return;
    const formData = new FormData();
    formData.set("intent", "save_vendor");
    formData.set("vendor", newVendor);
    formData.set("leadTimeDays", newVendorLead);
    formData.set("safetyStockDays", newVendorSafety);
    submit(formData, { method: "POST" });
    setNewVendor("");
    setNewVendorLead("14");
    setNewVendorSafety("7");
  };

  const handleDeleteVendor = (configId: number) => {
    const formData = new FormData();
    formData.set("intent", "delete_vendor");
    formData.set("configId", String(configId));
    submit(formData, { method: "POST" });
  };

  const handleDeleteProduct = (productId: string) => {
    const formData = new FormData();
    formData.set("intent", "delete_product");
    formData.set("productId", productId);
    submit(formData, { method: "POST" });
  };

  return (
    <Page title="Settings" narrowWidth>
      <BlockStack gap="500">
        {/* Global Defaults */}
        <Layout>
          <Layout.AnnotatedSection
            title="Global Defaults"
            description="Default lead time and safety stock applied when no product or vendor override exists."
          >
            <Card>
              <FormLayout>
                <FormLayout.Group>
                  <TextField
                    label="Default Lead Time (days)"
                    type="number"
                    value={leadTimeDays}
                    onChange={setLeadTimeDays}
                    min={0}
                    autoComplete="off"
                  />
                  <TextField
                    label="Default Safety Stock (days)"
                    type="number"
                    value={safetyStockDays}
                    onChange={setSafetyStockDays}
                    min={0}
                    autoComplete="off"
                  />
                </FormLayout.Group>

                <Select
                  label="Velocity Calculation Window"
                  options={[
                    { label: "30 days", value: "30" },
                    { label: "60 days", value: "60" },
                    { label: "90 days", value: "90" },
                  ]}
                  value={velocityWindow}
                  onChange={setVelocityWindow}
                />

                <Select
                  label="YOY Comparison Mode"
                  options={[
                    { label: "Calendar Month", value: "calendar_month" },
                    { label: "Rolling 30-Day", value: "rolling_30" },
                    { label: "Rolling 90-Day", value: "rolling_90" },
                  ]}
                  value={yoyMode}
                  onChange={setYoyMode}
                />

                <Button onClick={handleSaveGlobal} loading={isSubmitting}>
                  Save Global Settings
                </Button>
              </FormLayout>
            </Card>
          </Layout.AnnotatedSection>
        </Layout>

        {/* Vendor Lead Times */}
        <Layout>
          <Layout.AnnotatedSection
            title="Vendor Lead Times"
            description="Set lead times per vendor. These override global defaults for all products from that vendor."
          >
            <Card>
              <BlockStack gap="400">
                {vendorConfigs.length > 0 && (
                  <IndexTable
                    resourceName={{ singular: "vendor", plural: "vendors" }}
                    itemCount={vendorConfigs.length}
                    headings={[
                      { title: "Vendor" },
                      { title: "Lead Time (days)" },
                      { title: "Safety Stock (days)" },
                      { title: "" },
                    ]}
                    selectable={false}
                  >
                    {vendorConfigs.map((vc: any, idx: number) => (
                      <IndexTable.Row id={String(vc.id)} key={vc.id} position={idx}>
                        <IndexTable.Cell>
                          <Text as="span" fontWeight="semibold">{vc.vendor}</Text>
                        </IndexTable.Cell>
                        <IndexTable.Cell>{vc.leadTimeDays}</IndexTable.Cell>
                        <IndexTable.Cell>{vc.safetyStockDays}</IndexTable.Cell>
                        <IndexTable.Cell>
                          <Button
                            tone="critical"
                            variant="plain"
                            onClick={() => handleDeleteVendor(vc.id)}
                          >
                            Remove
                          </Button>
                        </IndexTable.Cell>
                      </IndexTable.Row>
                    ))}
                  </IndexTable>
                )}

                <Text as="h3" variant="headingSm">Add Vendor Override</Text>
                <FormLayout>
                  <FormLayout.Group>
                    <Select
                      label="Vendor"
                      options={[
                        { label: "Select a vendor...", value: "" },
                        ...availableVendors.map((v: string) => ({ label: v, value: v })),
                      ]}
                      value={newVendor}
                      onChange={setNewVendor}
                    />
                    <TextField
                      label="Lead Time (days)"
                      type="number"
                      value={newVendorLead}
                      onChange={setNewVendorLead}
                      min={0}
                      autoComplete="off"
                    />
                    <TextField
                      label="Safety Stock (days)"
                      type="number"
                      value={newVendorSafety}
                      onChange={setNewVendorSafety}
                      min={0}
                      autoComplete="off"
                    />
                  </FormLayout.Group>
                  <Button onClick={handleSaveVendor} disabled={!newVendor}>
                    Add Vendor Lead Time
                  </Button>
                </FormLayout>
              </BlockStack>
            </Card>
          </Layout.AnnotatedSection>
        </Layout>

        {/* Product Overrides */}
        <Layout>
          <Layout.AnnotatedSection
            title="Product Lead Time Overrides"
            description="Per-product overrides take highest priority. These override both vendor and global defaults."
          >
            <Card>
              <BlockStack gap="400">
                {productConfigs.length > 0 ? (
                  <IndexTable
                    resourceName={{ singular: "override", plural: "overrides" }}
                    itemCount={productConfigs.length}
                    headings={[
                      { title: "Product" },
                      { title: "Lead Time (days)" },
                      { title: "Safety Stock (days)" },
                      { title: "" },
                    ]}
                    selectable={false}
                  >
                    {productConfigs.map((pc: any, idx: number) => (
                      <IndexTable.Row id={pc.productId || String(pc.id)} key={pc.id} position={idx}>
                        <IndexTable.Cell>
                          <Text as="span" fontWeight="semibold">
                            {pc.product?.title || pc.productId}
                          </Text>
                        </IndexTable.Cell>
                        <IndexTable.Cell>{pc.leadTimeDays}</IndexTable.Cell>
                        <IndexTable.Cell>{pc.safetyStockDays}</IndexTable.Cell>
                        <IndexTable.Cell>
                          <Button
                            tone="critical"
                            variant="plain"
                            onClick={() => handleDeleteProduct(pc.productId!)}
                          >
                            Remove
                          </Button>
                        </IndexTable.Cell>
                      </IndexTable.Row>
                    ))}
                  </IndexTable>
                ) : (
                  <Text as="p" tone="subdued">
                    No product-level overrides. Products will use vendor or global defaults.
                    You can set per-product lead times from the Dashboard by selecting products.
                  </Text>
                )}
              </BlockStack>
            </Card>
          </Layout.AnnotatedSection>
        </Layout>
      </BlockStack>
    </Page>
  );
}
