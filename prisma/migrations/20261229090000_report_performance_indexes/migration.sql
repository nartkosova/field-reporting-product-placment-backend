-- Analytics filters by created_at; without these every request scans the whole
-- table. store_id is included so per-store counts are read from the index only.
-- CreateIndex
CREATE INDEX `idx_podravka_facings_created_store` ON `podravka_facings`(`created_at`, `store_id`);

-- CreateIndex
CREATE INDEX `idx_report_photos_created_store` ON `report_photos`(`created_at`, `store_id`);

-- PPL report: every column it reads is in the index, so the table itself (and
-- the presence rows, ~90% of podravka_facings) is never touched. Column
-- order matches the GROUP BY, which avoids a temporary table.
-- CreateIndex
CREATE INDEX `idx_podravka_facings_ppl_report` ON `podravka_facings`(`record_type`, `user_id`, `store_id`, `category`, `created_at`, `facings_count`);

-- CreateIndex
CREATE INDEX `idx_competitor_facings_ppl_report` ON `competitor_facings`(`user_id`, `store_id`, `category`, `created_at`, `facings_count`, `competitor_id`);

-- Presence report: newest batch per store, then that batch's products.
-- CreateIndex
CREATE INDEX `idx_podravka_facings_latest_batch` ON `podravka_facings`(`record_type`, `store_id`, `created_at`, `batch_id`);

-- CreateIndex
CREATE INDEX `idx_podravka_facings_batch_product` ON `podravka_facings`(`batch_id`, `product_id`);

-- Date filters on competitor facings (admin home page totals, analytics).
-- CreateIndex
CREATE INDEX `idx_competitor_facings_created_store` ON `competitor_facings`(`created_at`, `store_id`);
