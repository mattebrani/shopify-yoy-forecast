import prisma from "~/db.server";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface CsvRow {
  date: string;
  product_id?: string;
  sku?: string;
  product_title?: string;
  units_sold: string;
  revenue?: string;
}

export interface ImportResult {
  rowsProcessed: number;
  rowsSkipped: number;
  productsUpdated: number;
  errors: Array<{ row: number; message: string }>;
}

// ─── CSV Parser ──────────────────────────────────────────────────────────────

/**
 * Parses a CSV string into an array of row objects.
 * Handles quoted fields and CRLF/LF line endings.
 */
export function parseCsv(csvText: string): CsvRow[] {
  const lines = csvText.replace(/\r\n/g, "\n").split("\n").filter(Boolean);
  if (lines.length < 2) return [];

  // Normalize headers
  const headers = lines[0]
    .split(",")
    .map((h) => h.trim().toLowerCase().replace(/['"]/g, "").replace(/\s+/g, "_"));

  const rows: CsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseCSVLine(lines[i]);
    if (values.length !== headers.length) continue;

    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx].trim().replace(/^['"]|['"]$/g, "");
    });

    rows.push(row as unknown as CsvRow);
  }

  return rows;
}

function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      result.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}

// ─── Importer ────────────────────────────────────────────────────────────────

/**
 * Imports CSV data into DailySalesAggregate.
 *
 * Supported CSV columns:
 * - date (required): YYYY-MM-DD or MM/DD/YYYY
 * - product_id or sku or product_title (at least one required): identifies the product
 * - units_sold (required): integer units sold
 * - revenue (optional): decimal revenue amount
 */
export async function importCsvData(
  csvText: string,
  shopDomain: string
): Promise<ImportResult> {
  const rows = parseCsv(csvText);
  const result: ImportResult = {
    rowsProcessed: 0,
    rowsSkipped: 0,
    productsUpdated: 0,
    errors: [],
  };

  if (rows.length === 0) {
    result.errors.push({ row: 0, message: "No data rows found in CSV" });
    return result;
  }

  // Pre-fetch all products for matching
  const allProducts = await prisma.product.findMany({
    select: { id: true, title: true, shopifyVariantId: true },
  });

  const productsUpdated = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 2; // +2 because row 1 is header, array is 0-indexed

    // Parse date
    const date = parseDate(row.date);
    if (!date) {
      result.errors.push({ row: rowNum, message: `Invalid date: ${row.date}` });
      result.rowsSkipped++;
      continue;
    }

    // Parse units
    const unitsSold = parseInt(row.units_sold, 10);
    if (isNaN(unitsSold) || unitsSold < 0) {
      result.errors.push({
        row: rowNum,
        message: `Invalid units_sold: ${row.units_sold}`,
      });
      result.rowsSkipped++;
      continue;
    }

    // Parse revenue
    const revenue = row.revenue ? parseFloat(row.revenue) : 0;

    // Resolve product ID
    const productId = await resolveProductId(row, allProducts);
    if (!productId) {
      result.errors.push({
        row: rowNum,
        message: `Cannot match product: ${row.product_id || row.sku || row.product_title || "no identifier"}`,
      });
      result.rowsSkipped++;
      continue;
    }

    // Upsert daily aggregate
    const dateOnly = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate()
    );

    const existing = await prisma.dailySalesAggregate.findUnique({
      where: { productId_date: { productId, date: dateOnly } },
    });

    if (existing) {
      await prisma.dailySalesAggregate.update({
        where: { id: existing.id },
        data: {
          unitsSold: existing.unitsSold + unitsSold,
          revenue: existing.revenue + revenue,
          orderCount: existing.orderCount + 1,
        },
      });
    } else {
      await prisma.dailySalesAggregate.create({
        data: {
          productId,
          date: dateOnly,
          unitsSold,
          revenue,
          orderCount: 1,
        },
      });
    }

    productsUpdated.add(productId);
    result.rowsProcessed++;
  }

  result.productsUpdated = productsUpdated.size;
  return result;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseDate(dateStr: string): Date | null {
  if (!dateStr) return null;

  // Try YYYY-MM-DD
  const isoMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return new Date(parseInt(isoMatch[1]), parseInt(isoMatch[2]) - 1, parseInt(isoMatch[3]));
  }

  // Try MM/DD/YYYY
  const usMatch = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usMatch) {
    return new Date(parseInt(usMatch[3]), parseInt(usMatch[1]) - 1, parseInt(usMatch[2]));
  }

  // Try Date constructor as fallback
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d;
}

async function resolveProductId(
  row: CsvRow,
  products: Array<{ id: string; title: string; shopifyVariantId: string | null }>
): Promise<string | null> {
  // 1. Direct product ID (Shopify GID or numeric)
  if (row.product_id) {
    const id = row.product_id.startsWith("gid://")
      ? row.product_id
      : `gid://shopify/Product/${row.product_id}`;

    const match = products.find((p) => p.id === id);
    if (match) return match.id;
  }

  // 2. Match by title (case-insensitive)
  if (row.product_title) {
    const title = row.product_title.toLowerCase().trim();
    const match = products.find((p) => p.title.toLowerCase().trim() === title);
    if (match) return match.id;
  }

  // 3. Match by SKU (stored as variant ID)
  if (row.sku) {
    const match = products.find(
      (p) => p.shopifyVariantId?.includes(row.sku!) ?? false
    );
    if (match) return match.id;
  }

  return null;
}
