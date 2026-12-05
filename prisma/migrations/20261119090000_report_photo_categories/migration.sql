-- A report photo can belong to any number of product categories.
CREATE TABLE `report_photo_categories` (
    `report_photo_category_id` INTEGER NOT NULL AUTO_INCREMENT,
    `photo_id` INTEGER NOT NULL,
    `category` VARCHAR(255) NOT NULL,

    UNIQUE INDEX `uniq_report_photo_category`(`photo_id`, `category`),
    INDEX `idx_report_photo_categories_category`(`category`),
    PRIMARY KEY (`report_photo_category_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `report_photo_categories` ADD CONSTRAINT `report_photo_categories_ibfk_1` FOREIGN KEY (`photo_id`) REFERENCES `report_photos`(`photo_id`) ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO `report_photo_categories` (`photo_id`, `category`)
SELECT `photo_id`, `category` FROM `report_photos` WHERE `category` <> '';
