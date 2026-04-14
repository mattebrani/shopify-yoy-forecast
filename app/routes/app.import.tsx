import {
  json,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
  unstable_parseMultipartFormData,
  unstable_createMemoryUploadHandler,
} from "@remix-run/node";
import { useActionData, useNavigation, useSubmit } from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  DropZone,
  BlockStack,
  Text,
  Banner,
  List,
  Button,
  InlineStack,
  Thumbnail,
  Box,
} from "@shopify/polaris";
import { useState, useCallback } from "react";
import { authenticate } from "~/shopify.server";
import { importCsvData, type ImportResult } from "~/lib/csv-importer";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return json({});
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shopDomain = session.shop;

  const uploadHandler = unstable_createMemoryUploadHandler({
    maxPartSize: 10_000_000, // 10MB max
  });

  const formData = await unstable_parseMultipartFormData(request, uploadHandler);
  const file = formData.get("csv_file") as File | null;

  if (!file) {
    return json({ error: "No file uploaded", result: null }, { status: 400 });
  }

  const csvText = await file.text();
  const result = await importCsvData(csvText, shopDomain);

  return json({ error: null, result });
};

export default function ImportPage() {
  const actionData = useActionData<{ error: string | null; result: ImportResult | null }>();
  const navigation = useNavigation();
  const submit = useSubmit();
  const isUploading = navigation.state === "submitting";

  const [file, setFile] = useState<File | null>(null);
  const [rejectedFiles, setRejectedFiles] = useState<File[]>([]);

  const handleDropAccepted = useCallback(
    (files: File[]) => {
      setFile(files[0]);
      setRejectedFiles([]);
    },
    []
  );

  const handleDropRejected = useCallback(
    (files: File[]) => {
      setRejectedFiles(files);
    },
    []
  );

  const handleUpload = () => {
    if (!file) return;
    const formData = new FormData();
    formData.append("csv_file", file);
    submit(formData, {
      method: "POST",
      encType: "multipart/form-data",
    });
  };

  const handleClear = () => {
    setFile(null);
    setRejectedFiles([]);
  };

  const fileUpload = !file && (
    <DropZone.FileUpload actionHint="Accepts .csv and .tsv files" />
  );

  const uploadedFile = file && (
    <InlineStack gap="200" align="center" blockAlign="center">
      <Box paddingBlockStart="200" paddingBlockEnd="200" paddingInlineStart="400">
        <InlineStack gap="200" blockAlign="center">
          <Text as="span" fontWeight="semibold">{file.name}</Text>
          <Text as="span" tone="subdued">
            ({(file.size / 1024).toFixed(1)} KB)
          </Text>
          <Button variant="plain" onClick={handleClear}>Remove</Button>
        </InlineStack>
      </Box>
    </InlineStack>
  );

  return (
    <Page title="Import Sales Data" narrowWidth>
      <BlockStack gap="500">
        <Layout>
          <Layout.Section>
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">Upload CSV File</Text>
                <Text as="p" tone="subdued">
                  Import historical sales data to supplement Shopify order data.
                  The CSV should contain daily sales per product.
                </Text>

                <Banner tone="info" title="Expected CSV Format">
                  <List>
                    <List.Item>
                      <strong>date</strong> (required): YYYY-MM-DD or MM/DD/YYYY
                    </List.Item>
                    <List.Item>
                      <strong>product_id</strong>, <strong>sku</strong>, or{" "}
                      <strong>product_title</strong> (at least one): identifies the product
                    </List.Item>
                    <List.Item>
                      <strong>units_sold</strong> (required): integer quantity
                    </List.Item>
                    <List.Item>
                      <strong>revenue</strong> (optional): decimal amount
                    </List.Item>
                  </List>
                </Banner>

                <DropZone
                  accept=".csv,.tsv,text/csv,text/tab-separated-values"
                  type="file"
                  onDropAccepted={handleDropAccepted}
                  onDropRejected={handleDropRejected}
                  allowMultiple={false}
                >
                  {uploadedFile}
                  {fileUpload}
                </DropZone>

                {rejectedFiles.length > 0 && (
                  <Banner tone="critical" title="Invalid file">
                    <Text as="p">Please upload a valid CSV or TSV file.</Text>
                  </Banner>
                )}

                <Button
                  onClick={handleUpload}
                  disabled={!file || isUploading}
                  loading={isUploading}
                  variant="primary"
                >
                  {isUploading ? "Importing..." : "Import Data"}
                </Button>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>

        {/* Results */}
        {actionData?.error && (
          <Banner tone="critical" title="Import Error">
            <Text as="p">{actionData.error}</Text>
          </Banner>
        )}

        {actionData?.result && (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Import Results</Text>

              <Banner
                tone={actionData.result.errors.length > 0 ? "warning" : "success"}
                title={
                  actionData.result.errors.length > 0
                    ? "Import completed with warnings"
                    : "Import successful"
                }
              >
                <List>
                  <List.Item>
                    Rows processed: <strong>{actionData.result.rowsProcessed}</strong>
                  </List.Item>
                  <List.Item>
                    Rows skipped: <strong>{actionData.result.rowsSkipped}</strong>
                  </List.Item>
                  <List.Item>
                    Products updated: <strong>{actionData.result.productsUpdated}</strong>
                  </List.Item>
                </List>
              </Banner>

              {actionData.result.errors.length > 0 && (
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm">Errors</Text>
                  {actionData.result.errors.slice(0, 20).map((err, idx) => (
                    <Text as="p" key={idx} tone="critical">
                      Row {err.row}: {err.message}
                    </Text>
                  ))}
                  {actionData.result.errors.length > 20 && (
                    <Text as="p" tone="subdued">
                      ... and {actionData.result.errors.length - 20} more errors
                    </Text>
                  )}
                </BlockStack>
              )}
            </BlockStack>
          </Card>
        )}
      </BlockStack>
    </Page>
  );
}
