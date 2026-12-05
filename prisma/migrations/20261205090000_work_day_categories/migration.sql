-- More day categories. Every value except planned_work is treated as a
-- non-working day by attendance and analytics, so existing logic keeps working.
ALTER TABLE `work_log_days`
    MODIFY `status` ENUM('planned_work', 'vacation', 'holiday', 'sick_day', 'day_off', 'business_trip', 'training', 'other') NOT NULL DEFAULT 'planned_work';
