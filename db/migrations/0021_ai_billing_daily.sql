-- 0021: ai_billing_daily — Google Cloud Billing actuals synced daily from the
-- BigQuery detailed export (api/_lib/billingSync.js). One row per (Pacific
-- invoice day, SKU); cost/credits in billing-account currency.
-- Idempotent: all guards use IF NOT EXISTS.
-- Down: DROP TABLE IF EXISTS ai_billing_daily;

CREATE TABLE IF NOT EXISTS ai_billing_daily (
  id serial PRIMARY KEY,
  day date NOT NULL,
  service text NOT NULL,
  sku text NOT NULL,
  sku_id varchar(32) NOT NULL,
  cost numeric(12, 6) NOT NULL,
  credits numeric(12, 6) NOT NULL DEFAULT '0',
  currency varchar(8) NOT NULL,
  usage_amount numeric(20, 2),
  usage_unit text,
  synced_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_billing_daily_day_idx ON ai_billing_daily (day);
CREATE UNIQUE INDEX IF NOT EXISTS ai_billing_daily_day_sku_idx ON ai_billing_daily (day, sku_id);
