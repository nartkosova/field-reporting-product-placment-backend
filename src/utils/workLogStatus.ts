// Categories that count as a working day: check-in, kilometres, fuel and
// verification all apply. Every other category is a non-working day.
export const WORKING_STATUSES = ["planned_work", "business_trip", "training"] as const;

export const isWorkingStatus = (status: unknown): boolean =>
  (WORKING_STATUSES as readonly unknown[]).includes(status ?? "planned_work");

// For SQL: `wld.status IN (...)`. Constant values only, never user input.
export const WORKING_STATUSES_SQL = WORKING_STATUSES.map((s) => `'${s}'`).join(", ");
