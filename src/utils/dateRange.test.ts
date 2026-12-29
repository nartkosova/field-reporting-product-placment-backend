import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dateRange } from "./dateRange";

describe("dateRange", () => {
  it("includes the whole end day", () => {
    assert.deepEqual(dateRange("rp.created_at", "2026-10-01", "2026-12-29"), {
      clauses: ["rp.created_at >= ?", "rp.created_at < DATE_ADD(?, INTERVAL 1 DAY)"],
      params: ["2026-10-01", "2026-12-29"],
    });
  });

  it("supports an open range", () => {
    assert.deepEqual(dateRange("d", undefined, "2026-12-29").params, ["2026-12-29"]);
    assert.deepEqual(dateRange("d"), { clauses: [], params: [] });
  });
});
