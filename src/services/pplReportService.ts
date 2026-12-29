import db from "../models/db";
import { RowDataPacket } from "mysql2";

const APP_TIMEZONE = process.env.APP_TIMEZONE || "Europe/Belgrade";

export type GroupBy = "entry" | "store" | "category" | "user" | "day";
const GROUPS = new Set<GroupBy>(["entry", "store", "category", "user", "day"]);

const SORT_FIELDS = new Set([
  "date",
  "user",
  "store_name",
  "category",
  "podravka",
  "competitor",
  "total",
  "share",
  "entries",
]);

export interface PplFilters {
  userIds: number[];
  storeIds: number[];
  categories: string[];
  businessUnit: string | null;
  startDate: string | null;
  endDate: string | null;
}

export interface PplRow {
  key: string;
  date: string | null;
  user_id: number | null;
  user: string | null;
  store_id: number | null;
  store_name: string | null;
  category: string | null;
  podravka: number;
  competitor: number;
  total: number;
  share: number | null;
  competitors: Record<string, number>;
  entries: number;
  last_at: string | null;
}

interface Entry extends PplRow {
  date: string;
}

interface Scope {
  userIds: number[];
  storeIds: number[];
  categories: string[];
  startDate: string | null;
  endDate: string | null;
  offset: number;
}

const UNKNOWN_BRAND = "Tjetër";

const toList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value])
    .map(String)
    .filter((item) => item && item !== "all");

const isDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

export const parsePplFilters = (query: Record<string, unknown>): PplFilters => ({
  userIds: toList(query.user_id).map(Number).filter(Number.isInteger),
  storeIds: toList(query.store_id).map(Number).filter(Number.isInteger),
  categories: toList(query.category),
  businessUnit: toList(query.business_unit)[0] ?? null,
  startDate: isDate(query.start_date) ? query.start_date : null,
  endDate: isDate(query.end_date) ? query.end_date : null,
});

// Minutes the app timezone is ahead of UTC on a given day. Used to bucket
// entries by the local calendar day the field team actually worked.
const utcOffsetMinutes = (date: string): number => {
  const instant = new Date(`${date}T12:00:00Z`);
  const local = new Date(instant.toLocaleString("en-US", { timeZone: APP_TIMEZONE }));
  const utc = new Date(instant.toLocaleString("en-US", { timeZone: "UTC" }));
  return Math.round((local.getTime() - utc.getTime()) / 60000);
};

const todayInAppTimezone = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: APP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const shiftDate = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

const daysBetween = (start: string, end: string) =>
  Math.round(
    (new Date(`${end}T12:00:00Z`).getTime() - new Date(`${start}T12:00:00Z`).getTime()) /
      86400000
  );

const shareOf = (podravka: number, competitor: number) =>
  podravka + competitor ? (podravka / (podravka + competitor)) * 100 : null;

const resolveCategories = async (filters: PplFilters): Promise<string[] | null> => {
  if (!filters.businessUnit) return filters.categories;

  const [rows] = await db
    .promise()
    .query<RowDataPacket[]>(
      "SELECT DISTINCT category FROM podravka_products WHERE business_unit = ?",
      [filters.businessUnit]
    );
  const unitCategories = rows.map((row) => String(row.category));
  const categories = filters.categories.length
    ? filters.categories.filter((category) => unitCategories.includes(category))
    : unitCategories;

  // A business unit with no matching categories matches nothing.
  return categories.length ? categories : null;
};

const buildWhere = (scope: Scope, extra: string[] = []) => {
  const conditions = [...extra];
  const values: Array<string | number> = [];

  const addList = (column: string, items: Array<string | number>) => {
    if (!items.length) return;
    conditions.push(`${column} IN (${items.map(() => "?").join(",")})`);
    values.push(...items);
  };
  addList("user_id", scope.userIds);
  addList("store_id", scope.storeIds);
  addList("category", scope.categories);

  if (scope.startDate) {
    conditions.push("created_at >= ? - INTERVAL ? MINUTE");
    values.push(`${scope.startDate} 00:00:00`, scope.offset);
  }
  if (scope.endDate) {
    conditions.push("created_at < ? - INTERVAL ? MINUTE");
    values.push(`${shiftDate(scope.endDate, 1)} 00:00:00`, scope.offset);
  }

  return { sql: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", values };
};

const queryRows = async (sql: string, values: Array<string | number> = []) => {
  const [rows] = await db.promise().query<RowDataPacket[]>(sql, values);
  return rows;
};

const loadNames = async (sql: string) =>
  new Map((await queryRows(sql)).map((row) => [Number(row.id), String(row.name)]));

const resolveScope = async (
  filters: PplFilters,
  startDate: string | null,
  endDate: string | null
): Promise<Scope | null> => {
  const categories = await resolveCategories(filters);
  if (categories === null) return null;

  return {
    userIds: filters.userIds,
    storeIds: filters.storeIds,
    categories,
    startDate,
    endDate,
    offset: utcOffsetMinutes(startDate || endDate || todayInAppTimezone()),
  };
};

const dayOf = (row: RowDataPacket) =>
  row.day instanceof Date ? row.day.toISOString().slice(0, 10) : String(row.day).slice(0, 10);

const entryKey = (row: RowDataPacket, day: string) =>
  `${row.user_id}|${row.store_id}|${row.category}|${day}`;

// One entry per reporter + store + category + local day, with Podravka and
// competitor facings summed. Both tables are filtered the same way, and an
// entry with only competitor facings is kept rather than dropped.
//
// The per-brand split is deliberately not loaded here: it is several times
// more rows than the entries themselves, and only the returned rows need it.
const loadEntries = async (scope: Scope): Promise<Entry[]> => {
  // Grouping by created_at matches the order of the *_ppl_report indexes, so
  // MySQL adds rows up as it reads them. Grouping by day would need a temporary
  // table; days are merged below instead.
  const loadTotals = (table: string, extra: string[] = []) => {
    const where = buildWhere(scope, extra);
    return queryRows(
      `SELECT user_id, store_id, category, created_at, SUM(facings_count) AS facings
       FROM ${table} ${where.sql}
       GROUP BY user_id, store_id, category, created_at`,
      where.values
    );
  };

  const [podravkaRows, untypedRows, competitorRows, users, stores] = await Promise.all([
    loadTotals("podravka_facings", ["record_type = 'FACINGS'"]),
    // Rows without a type count as facings. Kept separate because an OR with
    // IS NULL stops MySQL from reading the index in order.
    loadTotals("podravka_facings", ["record_type IS NULL"]),
    loadTotals("competitor_facings"),
    loadNames("SELECT user_id AS id, user AS name FROM users"),
    loadNames("SELECT store_id AS id, store_name AS name FROM stores"),
  ]);

  const entries = new Map<string, Entry>();
  const addRows = (rows: RowDataPacket[], side: "podravka" | "competitor") => {
    for (const row of rows) {
      const user = users.get(Number(row.user_id));
      const store = stores.get(Number(row.store_id));
      if (user === undefined || store === undefined) continue;

      const createdAt = new Date(row.created_at);
      const day = new Date(createdAt.getTime() + scope.offset * 60000)
        .toISOString()
        .slice(0, 10);
      const key = entryKey(row, day);
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          date: day,
          user_id: Number(row.user_id),
          user,
          store_id: Number(row.store_id),
          store_name: store,
          category: String(row.category),
          podravka: 0,
          competitor: 0,
          total: 0,
          share: null,
          competitors: {},
          entries: 1,
          last_at: null,
        };
        entries.set(key, entry);
      }
      const lastAt = createdAt.toISOString();
      if (!entry.last_at || lastAt > entry.last_at) entry.last_at = lastAt;
      entry[side] += Number(row.facings || 0);
    }
  };
  addRows(podravkaRows, "podravka");
  addRows(untypedRows, "podravka");
  addRows(competitorRows, "competitor");

  const result = [...entries.values()];
  for (const entry of result) {
    entry.total = entry.podravka + entry.competitor;
    entry.share = shareOf(entry.podravka, entry.competitor);
  }
  return result;
};

const loadBrandNames = () =>
  loadNames("SELECT competitor_id AS id, brand_name AS name FROM competitor_brands");

const loadBrandTotals = async (scope: Scope) => {
  const where = buildWhere(scope);
  const [rows, brands] = await Promise.all([
    // "+ 0" keeps MySQL off the competitor_id index. Grouping through it means
    // fetching every row from the table, ~10x slower than the report index.
    queryRows(
      `SELECT competitor_id + 0 AS brand_id, SUM(facings_count) AS facings
       FROM competitor_facings ${where.sql}
       GROUP BY brand_id`,
      where.values
    ),
    loadBrandNames(),
  ]);

  const totals = new Map<string, number>();
  for (const row of rows) {
    const brand = brands.get(Number(row.brand_id)) ?? UNKNOWN_BRAND;
    totals.set(brand, (totals.get(brand) || 0) + Number(row.facings || 0));
  }
  return totals;
};

const GROUP_COLUMN: Record<Exclude<GroupBy, "entry">, string> = {
  store: "store_id",
  user: "user_id",
  category: "category",
  day: "DATE(created_at + INTERVAL ? MINUTE)",
};

// Fills `competitors` on the rows being returned.
const attachBrands = async (rows: PplRow[], groupBy: GroupBy, scope: Scope, all: boolean) => {
  if (!rows.length) return;

  const byKey = new Map(rows.map((row) => [row.key, row]));
  const where = buildWhere(scope);
  let sql: string;
  let values: Array<string | number>;

  if (groupBy === "entry") {
    let pageSql = "";
    const pageValues: Array<string | number> = [];
    if (!all) {
      // Only the entries on this page: each is one reporter, store, category
      // and local day.
      pageSql = `${where.sql ? "AND" : "WHERE"} (${rows
        .map((row) => {
          pageValues.push(
            row.user_id!,
            row.store_id!,
            row.category!,
            `${row.date} 00:00:00`,
            scope.offset,
            `${shiftDate(row.date!, 1)} 00:00:00`,
            scope.offset
          );
          return `(user_id = ? AND store_id = ? AND category = ?
            AND created_at >= ? - INTERVAL ? MINUTE AND created_at < ? - INTERVAL ? MINUTE)`;
        })
        .join(" OR ")})`;
    }
    sql = `SELECT user_id, store_id, category,
                  DATE(created_at + INTERVAL ? MINUTE) AS day,
                  competitor_id, SUM(facings_count) AS facings
           FROM competitor_facings ${where.sql} ${pageSql}
           GROUP BY user_id, store_id, category, day, competitor_id`;
    values = [scope.offset, ...where.values, ...pageValues];
  } else {
    sql = `SELECT ${GROUP_COLUMN[groupBy]} AS ${groupBy === "day" ? "day" : "group_key"},
                  competitor_id, SUM(facings_count) AS facings
           FROM competitor_facings ${where.sql}
           GROUP BY 1, competitor_id`;
    values = [...(groupBy === "day" ? [scope.offset] : []), ...where.values];
  }

  const [brandRows, brands] = await Promise.all([queryRows(sql, values), loadBrandNames()]);
  for (const brandRow of brandRows) {
    const key =
      groupBy === "entry"
        ? entryKey(brandRow, dayOf(brandRow))
        : groupBy === "day"
        ? dayOf(brandRow)
        : String(brandRow.group_key);
    const row = byKey.get(key);
    if (!row) continue;
    const brand = brands.get(Number(brandRow.competitor_id)) ?? UNKNOWN_BRAND;
    row.competitors[brand] = (row.competitors[brand] || 0) + Number(brandRow.facings || 0);
  }
};

const groupEntries = (entries: Entry[], groupBy: GroupBy): PplRow[] => {
  if (groupBy === "entry") return entries;

  const groups = new Map<string, PplRow>();
  for (const entry of entries) {
    const key =
      groupBy === "store"
        ? String(entry.store_id)
        : groupBy === "user"
        ? String(entry.user_id)
        : groupBy === "category"
        ? String(entry.category)
        : entry.date;

    let row = groups.get(key);
    if (!row) {
      row = {
        key,
        date: groupBy === "day" ? entry.date : null,
        user_id: groupBy === "user" ? entry.user_id : null,
        user: groupBy === "user" ? entry.user : null,
        store_id: groupBy === "store" ? entry.store_id : null,
        store_name: groupBy === "store" ? entry.store_name : null,
        category: groupBy === "category" ? entry.category : null,
        podravka: 0,
        competitor: 0,
        total: 0,
        share: null,
        competitors: {},
        entries: 0,
        last_at: null,
      };
      groups.set(key, row);
    }

    row.podravka += entry.podravka;
    row.competitor += entry.competitor;
    row.entries += 1;
    if (entry.last_at && (!row.last_at || entry.last_at > row.last_at)) row.last_at = entry.last_at;
  }

  return [...groups.values()].map((row) => ({
    ...row,
    total: row.podravka + row.competitor,
    share: shareOf(row.podravka, row.competitor),
  }));
};

const collator = new Intl.Collator();
// ISO dates sort correctly as plain text, which is far cheaper than a collator.
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const sortRows = (rows: PplRow[], field: string, direction: "asc" | "desc") => {
  const factor = direction === "asc" ? 1 : -1;
  const valueOf = (row: PplRow) =>
    field === "date" ? row.last_at ?? row.date : (row as unknown as Record<string, unknown>)[field];

  return rows.sort((a, b) => {
    const left = valueOf(a);
    const right = valueOf(b);
    // Rows without a value (e.g. no share) always sink to the bottom.
    if (left === null || left === undefined) return 1;
    if (right === null || right === undefined) return -1;
    const order =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : field === "date"
        ? compareText(String(left), String(right))
        : collator.compare(String(left), String(right));
    // Ties need a fixed order, or rows could repeat or go missing across pages.
    return order ? order * factor : compareText(a.key, b.key);
  });
};

const summarize = (entries: Entry[]) => {
  const podravka = entries.reduce((sum, entry) => sum + entry.podravka, 0);
  const competitor = entries.reduce((sum, entry) => sum + entry.competitor, 0);
  return {
    podravka,
    competitor,
    share: shareOf(podravka, competitor),
    entries: entries.length,
    stores: new Set(entries.map((entry) => entry.store_id)).size,
    reporters: new Set(entries.map((entry) => entry.user_id)).size,
  };
};

const buildCharts = (entries: Entry[], byBrand: Map<string, number>) => {
  const byDay = new Map<string, { podravka: number; competitor: number }>();
  const byCategory = new Map<string, { podravka: number; competitor: number }>();

  for (const entry of entries) {
    const day = byDay.get(entry.date) || { podravka: 0, competitor: 0 };
    day.podravka += entry.podravka;
    day.competitor += entry.competitor;
    byDay.set(entry.date, day);

    const category = byCategory.get(String(entry.category)) || { podravka: 0, competitor: 0 };
    category.podravka += entry.podravka;
    category.competitor += entry.competitor;
    byCategory.set(String(entry.category), category);
  }

  const podravkaTotal = entries.reduce((sum, entry) => sum + entry.podravka, 0);

  return {
    trend: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, value]) => ({ date, ...value, share: shareOf(value.podravka, value.competitor) })),
    categories: [...byCategory.entries()]
      .map(([category, value]) => ({
        category,
        ...value,
        share: shareOf(value.podravka, value.competitor),
      }))
      .sort((a, b) => b.podravka + b.competitor - (a.podravka + a.competitor)),
    // Podravka is ranked alongside the competitor brands it shares shelves with.
    brands: [
      { brand: "Podravka", facings: podravkaTotal, is_podravka: true },
      ...[...byBrand.entries()].map(([brand, facings]) => ({ brand, facings, is_podravka: false })),
    ]
      .filter((item) => item.facings > 0)
      .sort((a, b) => b.facings - a.facings),
  };
};

export const getPplReport = async (
  filters: PplFilters,
  options: {
    groupBy: string;
    sort: string;
    direction: string;
    limit: number;
    offset: number;
    all: boolean;
  }
) => {
  const groupBy: GroupBy = GROUPS.has(options.groupBy as GroupBy)
    ? (options.groupBy as GroupBy)
    : "entry";
  const sortField = SORT_FIELDS.has(options.sort)
    ? options.sort
    : groupBy === "entry" || groupBy === "day"
    ? "date"
    : "total";
  const direction = options.direction === "asc" ? "asc" : "desc";

  // The previous period has the same length and ends the day before.
  const hasRange = filters.startDate && filters.endDate;
  const previousRange = hasRange
    ? {
        start: shiftDate(filters.startDate!, -(daysBetween(filters.startDate!, filters.endDate!) + 1)),
        end: shiftDate(filters.startDate!, -1),
      }
    : null;

  const [scope, previousScope] = await Promise.all([
    resolveScope(filters, filters.startDate, filters.endDate),
    previousRange ? resolveScope(filters, previousRange.start, previousRange.end) : null,
  ]);

  const [entries, brandTotals, previousEntries] = await Promise.all([
    scope ? loadEntries(scope) : [],
    scope ? loadBrandTotals(scope) : new Map<string, number>(),
    previousRange ? (previousScope ? loadEntries(previousScope) : []) : null,
  ]);

  const rows = sortRows(groupEntries(entries, groupBy), sortField, direction);
  const data = options.all ? rows : rows.slice(options.offset, options.offset + options.limit);
  if (scope) await attachBrands(data, groupBy, scope, options.all);
  const brandColumns = [...brandTotals.keys()].sort((a, b) => a.localeCompare(b));

  return {
    group_by: groupBy,
    sort: sortField,
    direction,
    total: rows.length,
    data,
    brands: brandColumns,
    summary: summarize(entries),
    previous_summary: previousEntries ? summarize(previousEntries) : null,
    previous_range: previousRange,
    charts: buildCharts(entries, brandTotals),
  };
};
