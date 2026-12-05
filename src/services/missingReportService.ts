import { ResultSetHeader, RowDataPacket } from "mysql2";
import db from "../models/db";
import { resolveWorkLogDayId } from "./workLogLinkService";

export const DEFAULT_MISSING_THRESHOLD = 2;
const MAX_THRESHOLD = 100;

export type ThresholdScope = "default" | "category" | "product";

export class MissingReportError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface MissingCheckInput {
  batch_id: string;
  store_id: number;
  category: string;
  checked_at?: string | null;
  work_log_day_id?: number | null;
  work_date?: string | null;
  items: Array<{ product_id: number; is_low: boolean }>;
}

const BATCH_ID_PATTERN = /^[A-Za-z0-9-]{8,45}$/;

// A check made offline is uploaded later; keep the time it was made so the
// streak order is right, but never trust a time in the future.
const resolveCheckedAt = (value: unknown): Date => {
  const now = new Date();
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return now;
  const parsed = new Date(value);
  return parsed > now ? now : parsed;
};

export const createMissingCheck = async (
  userId: number,
  input: MissingCheckInput
): Promise<{ check_id: number; duplicate: boolean }> => {
  const storeId = Number(input?.store_id);
  const category = typeof input?.category === "string" ? input.category.trim() : "";
  const batchId = typeof input?.batch_id === "string" ? input.batch_id.trim() : "";
  const items = Array.isArray(input?.items) ? input.items : null;

  if (!BATCH_ID_PATTERN.test(batchId)) throw new MissingReportError(400, "batch_id mungon ose është i pavlefshëm.");
  if (!Number.isInteger(storeId) || storeId <= 0) throw new MissingReportError(400, "store_id është i detyrueshëm.");
  if (!category) throw new MissingReportError(400, "Kategoria është e detyrueshme.");
  if (!items || !items.length) throw new MissingReportError(400, "Lista e produkteve është e zbrazët.");

  const seen = new Set<number>();
  for (const item of items) {
    const productId = Number(item?.product_id);
    if (!Number.isInteger(productId) || productId <= 0 || typeof item?.is_low !== "boolean") {
      throw new MissingReportError(400, "Çdo produkt duhet të ketë product_id dhe is_low.");
    }
    if (seen.has(productId)) throw new MissingReportError(400, "Produkt i përsëritur në listë.");
    seen.add(productId);
  }

  // Offline sync may resend a check that already reached the server.
  const [existing] = await db
    .promise()
    .query<RowDataPacket[]>("SELECT check_id, user_id FROM missing_checks WHERE batch_id = ?", [batchId]);
  if (existing.length) {
    if (Number(existing[0].user_id) !== userId) throw new MissingReportError(409, "batch_id është në përdorim.");
    return { check_id: Number(existing[0].check_id), duplicate: true };
  }

  const [storeRows] = await db
    .promise()
    .query<RowDataPacket[]>("SELECT store_id FROM stores WHERE store_id = ?", [storeId]);
  if (!storeRows.length) throw new MissingReportError(404, "Shitorja nuk ekziston");

  const productIds = [...seen];
  const [productRows] = await db
    .promise()
    .query<RowDataPacket[]>(
      `SELECT product_id FROM podravka_products WHERE product_id IN (${productIds.map(() => "?").join(",")})`,
      productIds
    );
  if (productRows.length !== productIds.length) throw new MissingReportError(400, "Një ose më shumë produkte nuk ekzistojnë.");

  let workLogDayId: number;
  try {
    workLogDayId = await resolveWorkLogDayId({
      userId,
      workLogDayId: input.work_log_day_id ? Number(input.work_log_day_id) : null,
      workDate: input.work_date ?? null,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "WORK_LOG_DAY_NOT_FOUND") {
      throw new MissingReportError(404, "Work log day not found");
    }
    throw error;
  }

  const connection = await db.promise().getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute<ResultSetHeader>(
      `INSERT INTO missing_checks (batch_id, user_id, store_id, work_log_day_id, category, checked_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [batchId, userId, storeId, workLogDayId, category, resolveCheckedAt(input.checked_at)]
    );
    const checkId = result.insertId;
    await connection.query(
      "INSERT INTO missing_check_items (check_id, product_id, is_low) VALUES ?",
      [items.map((item) => [checkId, Number(item.product_id), item.is_low ? 1 : 0])]
    );
    await connection.commit();
    return { check_id: checkId, duplicate: false };
  } catch (error: any) {
    await connection.rollback();
    // Two parallel uploads of the same queued check.
    if (error?.code === "ER_DUP_ENTRY") {
      const [rows] = await db
        .promise()
        .query<RowDataPacket[]>("SELECT check_id FROM missing_checks WHERE batch_id = ?", [batchId]);
      if (rows.length) return { check_id: Number(rows[0].check_id), duplicate: true };
    }
    throw error;
  } finally {
    connection.release();
  }
};

// ---- Thresholds -----------------------------------------------------------

export interface ThresholdSettings {
  default: number;
  categories: Record<string, number>;
  products: Record<string, number>;
}

export const getThresholds = async (): Promise<ThresholdSettings> => {
  const [rows] = await db
    .promise()
    .query<RowDataPacket[]>("SELECT scope, scope_key, threshold FROM missing_thresholds");
  const settings: ThresholdSettings = { default: DEFAULT_MISSING_THRESHOLD, categories: {}, products: {} };
  for (const row of rows) {
    const value = Number(row.threshold);
    if (row.scope === "default") settings.default = value;
    else if (row.scope === "category") settings.categories[String(row.scope_key)] = value;
    else if (row.scope === "product") settings.products[String(row.scope_key)] = value;
  }
  return settings;
};

export const resolveThreshold = (settings: ThresholdSettings, productId: number, category: string) =>
  settings.products[String(productId)] ?? settings.categories[category] ?? settings.default;

// `threshold: null` removes a category/product override (the default row is
// reset to 2 instead, so there is always one).
export const setThreshold = async (scope: unknown, key: unknown, threshold: unknown) => {
  if (scope !== "default" && scope !== "category" && scope !== "product") {
    throw new MissingReportError(400, "scope duhet të jetë default, category ose product.");
  }
  let scopeKey = "";
  if (scope === "category") {
    scopeKey = typeof key === "string" ? key.trim() : "";
    if (!scopeKey) throw new MissingReportError(400, "Kategoria është e detyrueshme.");
  } else if (scope === "product") {
    const productId = Number(key);
    if (!Number.isInteger(productId) || productId <= 0) throw new MissingReportError(400, "product_id i pavlefshëm.");
    const [rows] = await db
      .promise()
      .query<RowDataPacket[]>("SELECT product_id FROM podravka_products WHERE product_id = ?", [productId]);
    if (!rows.length) throw new MissingReportError(404, "Produkti nuk ekziston.");
    scopeKey = String(productId);
  }

  if (threshold === null || threshold === undefined || threshold === "") {
    if (scope === "default") {
      threshold = DEFAULT_MISSING_THRESHOLD;
    } else {
      await db
        .promise()
        .execute("DELETE FROM missing_thresholds WHERE scope = ? AND scope_key = ?", [scope, scopeKey]);
      return getThresholds();
    }
  }

  const value = Number(threshold);
  if (!Number.isInteger(value) || value < 1 || value > MAX_THRESHOLD) {
    throw new MissingReportError(400, `Pragu duhet të jetë numër i plotë 1-${MAX_THRESHOLD}.`);
  }

  await db.promise().execute(
    `INSERT INTO missing_thresholds (scope, scope_key, threshold) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE threshold = VALUES(threshold)`,
    [scope, scopeKey, value]
  );
  return getThresholds();
};

// ---- Streaks --------------------------------------------------------------

export interface MissingStreakRow {
  store_id: number;
  store_name: string;
  store_code: string;
  product_id: number;
  product_name: string;
  podravka_code: string;
  category: string;
  product_category: string;
  streak: number;
  threshold: number;
  check_count: number;
  first_low_at: string | null;
  last_checked_at: string;
  last_user_id: number;
  last_user: string;
}

// For every store/product pair: how many of its most recent checks in a row
// were ticked low. Counted per store, newest first, stopping at the first
// check where the product was fine.
const loadStreaks = async ({
  storeIds,
  categories,
  productIds,
}: {
  storeIds?: number[];
  categories?: string[];
  productIds?: number[];
}): Promise<Omit<MissingStreakRow, "threshold">[]> => {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (storeIds?.length) {
    where.push(`mc.store_id IN (${storeIds.map(() => "?").join(",")})`);
    params.push(...storeIds);
  }
  if (categories?.length) {
    where.push(`p.category IN (${categories.map(() => "?").join(",")})`);
    params.push(...categories);
  }
  if (productIds?.length) {
    where.push(`mci.product_id IN (${productIds.map(() => "?").join(",")})`);
    params.push(...productIds);
  }
  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [rows] = await db.promise().query<RowDataPacket[]>(
    `
      WITH ranked AS (
        SELECT
          mc.store_id,
          mci.product_id,
          mci.is_low,
          mc.checked_at,
          mc.user_id,
          ROW_NUMBER() OVER (
            PARTITION BY mc.store_id, mci.product_id
            ORDER BY mc.checked_at DESC, mc.check_id DESC
          ) AS rn
        FROM missing_check_items mci
        JOIN missing_checks mc ON mc.check_id = mci.check_id
        JOIN podravka_products p ON p.product_id = mci.product_id
        ${whereClause}
      ),
      summary AS (
        SELECT
          store_id,
          product_id,
          COUNT(*) AS check_count,
          MIN(CASE WHEN is_low = 0 THEN rn END) AS first_ok_rn
        FROM ranked
        GROUP BY store_id, product_id
      )
      SELECT
        s.store_id,
        st.store_name,
        st.store_code,
        s.product_id,
        p.name AS product_name,
        p.podravka_code,
        p.category,
        p.product_category,
        s.check_count,
        COALESCE(s.first_ok_rn - 1, s.check_count) AS streak,
        latest.checked_at AS last_checked_at,
        latest.user_id AS last_user_id,
        u.user AS last_user,
        oldest_low.checked_at AS first_low_at
      FROM summary s
      JOIN ranked latest ON latest.store_id = s.store_id AND latest.product_id = s.product_id AND latest.rn = 1
      LEFT JOIN ranked oldest_low
        ON oldest_low.store_id = s.store_id
       AND oldest_low.product_id = s.product_id
       AND oldest_low.rn = COALESCE(s.first_ok_rn - 1, s.check_count)
       AND oldest_low.is_low = 1
      JOIN stores st ON st.store_id = s.store_id
      JOIN podravka_products p ON p.product_id = s.product_id
      JOIN users u ON u.user_id = latest.user_id
    `,
    params
  );

  return rows.map((row) => ({
    store_id: Number(row.store_id),
    store_name: String(row.store_name),
    store_code: String(row.store_code),
    product_id: Number(row.product_id),
    product_name: String(row.product_name),
    podravka_code: String(row.podravka_code),
    category: String(row.category),
    product_category: String(row.product_category),
    streak: Number(row.streak),
    check_count: Number(row.check_count),
    first_low_at: row.first_low_at ? new Date(row.first_low_at).toISOString() : null,
    last_checked_at: new Date(row.last_checked_at).toISOString(),
    last_user_id: Number(row.last_user_id),
    last_user: String(row.last_user),
  }));
};

// Admin report: store/product pairs whose low streak reached their threshold.
// `includeBelow` also returns pairs that are low but not yet at threshold
// ("watch list").
export const getMissingReport = async (filters: {
  storeIds?: number[];
  categories?: string[];
  productIds?: number[];
  includeBelow?: boolean;
}) => {
  const [settings, streaks] = await Promise.all([getThresholds(), loadStreaks(filters)]);
  const data: MissingStreakRow[] = streaks
    .filter((row) => row.streak > 0)
    .map((row) => ({ ...row, threshold: resolveThreshold(settings, row.product_id, row.category) }))
    .filter((row) => filters.includeBelow || row.streak >= row.threshold)
    .sort(
      (a, b) =>
        b.streak / b.threshold - a.streak / a.threshold ||
        b.streak - a.streak ||
        a.store_name.localeCompare(b.store_name) ||
        a.product_name.localeCompare(b.product_name)
    );

  return {
    data,
    thresholds: settings,
    summary: {
      flagged: data.filter((row) => row.streak >= row.threshold).length,
      watching: data.filter((row) => row.streak < row.threshold).length,
      stores: new Set(data.filter((row) => row.streak >= row.threshold).map((row) => row.store_id)).size,
    },
  };
};

// For the employee form: the current streak of every product checked before
// in this store and category, so they see what was low last time.
export const getStoreMissingStatus = async (storeId: number, category: string) => {
  const [settings, streaks] = await Promise.all([
    getThresholds(),
    loadStreaks({ storeIds: [storeId], categories: category ? [category] : undefined }),
  ]);
  return streaks.map((row) => ({
    product_id: row.product_id,
    streak: row.streak,
    threshold: resolveThreshold(settings, row.product_id, row.category),
    last_checked_at: row.last_checked_at,
  }));
};

// ---- Editing submitted checks ---------------------------------------------

// Employees manage their own checks; admins can manage anyone's.
const loadOwnedCheck = async (checkId: number, userId: number, isAdmin: boolean) => {
  if (!Number.isInteger(checkId) || checkId <= 0) throw new MissingReportError(400, "check_id i pavlefshëm.");
  const [rows] = await db.promise().query<RowDataPacket[]>(
    `SELECT mc.check_id, mc.user_id, mc.store_id, s.store_name, mc.category, mc.checked_at
     FROM missing_checks mc
     JOIN stores s ON s.store_id = mc.store_id
     WHERE mc.check_id = ? ${isAdmin ? "" : "AND mc.user_id = ?"}`,
    isAdmin ? [checkId] : [checkId, userId]
  );
  if (!rows.length) throw new MissingReportError(404, "Raporti nuk u gjet.");
  return rows[0];
};

export const listUserChecks = async (userId: number, offset: number, limit: number) => {
  const [rows] = await db.promise().query<RowDataPacket[]>(
    `SELECT mc.check_id, mc.store_id, s.store_name, mc.category, mc.checked_at,
            COUNT(mci.item_id) AS item_count,
            COALESCE(SUM(mci.is_low), 0) AS low_count
     FROM missing_checks mc
     JOIN stores s ON s.store_id = mc.store_id
     LEFT JOIN missing_check_items mci ON mci.check_id = mc.check_id
     WHERE mc.user_id = ?
     GROUP BY mc.check_id, mc.store_id, s.store_name, mc.category, mc.checked_at
     ORDER BY mc.checked_at DESC, mc.check_id DESC
     LIMIT ? OFFSET ?`,
    [userId, limit, offset]
  );
  return rows.map((row) => ({
    check_id: Number(row.check_id),
    store_id: Number(row.store_id),
    store_name: String(row.store_name),
    category: String(row.category),
    checked_at: new Date(row.checked_at).toISOString(),
    item_count: Number(row.item_count),
    low_count: Number(row.low_count),
  }));
};

export const getCheck = async (checkId: number, userId: number, isAdmin: boolean) => {
  const check = await loadOwnedCheck(checkId, userId, isAdmin);
  const [items] = await db.promise().query<RowDataPacket[]>(
    `SELECT mci.product_id, mci.is_low, p.name, p.category, p.product_category
     FROM missing_check_items mci
     JOIN podravka_products p ON p.product_id = mci.product_id
     WHERE mci.check_id = ?
     ORDER BY p.product_category, p.name`,
    [checkId]
  );
  return {
    check_id: Number(check.check_id),
    store_id: Number(check.store_id),
    store_name: String(check.store_name),
    category: String(check.category),
    checked_at: new Date(check.checked_at).toISOString(),
    items: items.map((item) => ({
      product_id: Number(item.product_id),
      is_low: Boolean(item.is_low),
      name: String(item.name),
      category: String(item.category),
      product_category: String(item.product_category),
    })),
  };
};

// Replaces the product list of a check. The check keeps its original time,
// so its place in each product's streak doesn't move.
export const updateCheck = async (
  checkId: number,
  userId: number,
  isAdmin: boolean,
  items: unknown
) => {
  await loadOwnedCheck(checkId, userId, isAdmin);
  if (!Array.isArray(items) || !items.length) throw new MissingReportError(400, "Lista e produkteve është e zbrazët.");
  const seen = new Set<number>();
  for (const item of items) {
    const productId = Number(item?.product_id);
    if (!Number.isInteger(productId) || productId <= 0 || typeof item?.is_low !== "boolean") {
      throw new MissingReportError(400, "Çdo produkt duhet të ketë product_id dhe is_low.");
    }
    if (seen.has(productId)) throw new MissingReportError(400, "Produkt i përsëritur në listë.");
    seen.add(productId);
  }
  const productIds = [...seen];
  const [productRows] = await db
    .promise()
    .query<RowDataPacket[]>(
      `SELECT product_id FROM podravka_products WHERE product_id IN (${productIds.map(() => "?").join(",")})`,
      productIds
    );
  if (productRows.length !== productIds.length) throw new MissingReportError(400, "Një ose më shumë produkte nuk ekzistojnë.");

  const connection = await db.promise().getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute("DELETE FROM missing_check_items WHERE check_id = ?", [checkId]);
    await connection.query(
      "INSERT INTO missing_check_items (check_id, product_id, is_low) VALUES ?",
      [items.map((item: { product_id: number; is_low: boolean }) => [checkId, Number(item.product_id), item.is_low ? 1 : 0])]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return getCheck(checkId, userId, isAdmin);
};

export const deleteCheck = async (checkId: number, userId: number, isAdmin: boolean) => {
  await loadOwnedCheck(checkId, userId, isAdmin);
  await db.promise().execute("DELETE FROM missing_checks WHERE check_id = ?", [checkId]);
};
