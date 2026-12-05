-- Missing (low stock) reports: on a store visit the employee ticks which
-- products of a category are low. Each check stores every product shown, so
-- an unticked product (is_low = 0) breaks that store/product's low streak.
CREATE TABLE `missing_checks` (
    `check_id` INTEGER NOT NULL AUTO_INCREMENT,
    `batch_id` VARCHAR(45) NOT NULL,
    `user_id` INTEGER NOT NULL,
    `store_id` INTEGER NOT NULL,
    `work_log_day_id` INTEGER NULL,
    `category` VARCHAR(255) NOT NULL,
    `checked_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE INDEX `uniq_missing_checks_batch_id`(`batch_id`),
    INDEX `idx_missing_checks_store_id`(`store_id`),
    INDEX `idx_missing_checks_user_id`(`user_id`),
    INDEX `idx_missing_checks_work_log_day_id`(`work_log_day_id`),
    PRIMARY KEY (`check_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `missing_check_items` (
    `item_id` INTEGER NOT NULL AUTO_INCREMENT,
    `check_id` INTEGER NOT NULL,
    `product_id` INTEGER NOT NULL,
    `is_low` BOOLEAN NOT NULL DEFAULT false,

    UNIQUE INDEX `uniq_missing_check_items_check_product`(`check_id`, `product_id`),
    INDEX `idx_missing_check_items_product_id`(`product_id`),
    PRIMARY KEY (`item_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- How many low checks in a row before a store/product shows in the report.
-- Resolution: product, then category, then the single 'default' row.
CREATE TABLE `missing_thresholds` (
    `threshold_id` INTEGER NOT NULL AUTO_INCREMENT,
    `scope` ENUM('default', 'category', 'product') NOT NULL,
    `scope_key` VARCHAR(255) NOT NULL DEFAULT '',
    `threshold` INTEGER NOT NULL,
    `updated_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    UNIQUE INDEX `uniq_missing_thresholds_scope`(`scope`, `scope_key`),
    PRIMARY KEY (`threshold_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `missing_thresholds` (`scope`, `scope_key`, `threshold`) VALUES ('default', '', 2);

ALTER TABLE `missing_checks` ADD CONSTRAINT `missing_checks_ibfk_1` FOREIGN KEY (`user_id`) REFERENCES `users`(`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `missing_checks` ADD CONSTRAINT `missing_checks_ibfk_2` FOREIGN KEY (`store_id`) REFERENCES `stores`(`store_id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `missing_checks` ADD CONSTRAINT `missing_checks_ibfk_3` FOREIGN KEY (`work_log_day_id`) REFERENCES `work_log_days`(`work_log_day_id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `missing_check_items` ADD CONSTRAINT `missing_check_items_ibfk_1` FOREIGN KEY (`check_id`) REFERENCES `missing_checks`(`check_id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `missing_check_items` ADD CONSTRAINT `missing_check_items_ibfk_2` FOREIGN KEY (`product_id`) REFERENCES `podravka_products`(`product_id`) ON DELETE CASCADE ON UPDATE CASCADE;
