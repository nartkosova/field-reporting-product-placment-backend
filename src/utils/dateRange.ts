// Limits a timestamp or date column to whole days, both ends included.
//
// The column is compared as is. Wrapping it in DATE() would stop MySQL from
// using an index on it and force a scan of the whole table.
export const dateRange = (column: string, startDate?: string, endDate?: string) => {
  const clauses: string[] = [];
  const params: string[] = [];

  if (startDate) {
    clauses.push(`${column} >= ?`);
    params.push(startDate);
  }
  if (endDate) {
    clauses.push(`${column} < DATE_ADD(?, INTERVAL 1 DAY)`);
    params.push(endDate);
  }

  return { clauses, params };
};
