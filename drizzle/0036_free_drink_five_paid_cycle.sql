ALTER TABLE "customer_order_promotion_state"
  ADD COLUMN "uses_five_paid_cycle" boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT "customer_order_promotion_state_progress_count_range_check",
  ADD CONSTRAINT "customer_order_promotion_state_progress_count_range_check"
    CHECK ("progress_count" BETWEEN 0 AND CASE WHEN "uses_five_paid_cycle" THEN 5 ELSE 4 END);
