BEGIN;
SET LOCAL TIME ZONE 'Asia/Shanghai';
CREATE SCHEMA raw;
CREATE SCHEMA analytics;

CREATE TABLE raw.products (
  id int PRIMARY KEY, category text NOT NULL, price_fen int NOT NULL CHECK(price_fen > 0)
);
CREATE TABLE raw.orders (
  id int PRIMARY KEY, channel text NOT NULL, region text NOT NULL,
  paid_at timestamptz, paid_fen int NOT NULL CHECK(paid_fen >= 0),
  CHECK ((paid_at IS NULL) = (paid_fen = 0))
);
CREATE TABLE raw.order_items (
  order_id int REFERENCES raw.orders, product_id int REFERENCES raw.products,
  quantity int NOT NULL CHECK(quantity > 0), PRIMARY KEY(order_id, product_id)
);
CREATE TABLE raw.refunds (
  order_id int REFERENCES raw.orders, seq int, refunded_at timestamptz NOT NULL,
  amount_fen int NOT NULL CHECK(amount_fen > 0), PRIMARY KEY(order_id, seq)
);

-- Deterministic integer sequences. June livestream conversions drop sharply.
INSERT INTO raw.products
SELECT i, (ARRAY['家居','服装','数码'])[1+i%3], 1500+i*137
FROM generate_series(1,100) i;

WITH samples AS (
  SELECT i,
    (ARRAY['直播','商城','搜索','门店'])[1+(i/7)%4] AS channel,
    (ARRAY['华东','华南','华北','西部'])[1+(i/31)%4] AS region
  FROM generate_series(1,100000) i
)
INSERT INTO raw.orders
SELECT i, channel, region, NULL, 0 FROM samples;

INSERT INTO raw.order_items
SELECT id, 1+id%100, 1+id%3 FROM raw.orders
UNION ALL
SELECT id, 1+(id+19)%100, 1 FROM raw.orders WHERE id%4=0;

WITH totals AS (
  SELECT order_id, sum(quantity*price_fen) AS amount,
         date '2025-01-01' + (order_id-1)%365 AS d
  FROM raw.order_items JOIN raw.products ON product_id=id GROUP BY order_id
)
UPDATE raw.orders o SET paid_fen=t.amount, paid_at=t.d + time '12:00'
FROM totals t WHERE o.id=t.order_id AND o.id%23<>0
  AND NOT (o.channel='直播' AND t.d BETWEEN '2025-06-01' AND '2025-06-30' AND o.id%3<>0);

INSERT INTO raw.refunds
SELECT id, 1, paid_at + interval '3 days', paid_fen/3
FROM raw.orders WHERE paid_at IS NOT NULL AND
  (id%13=0 OR (paid_at >= '2025-08-01' AND paid_at < '2025-09-01' AND id%3=0))
UNION ALL
SELECT id, 2, paid_at + interval '7 days', paid_fen/4
FROM raw.orders WHERE paid_at IS NOT NULL AND id%91=0;

CREATE VIEW analytics.paid_orders AS
SELECT id AS order_id, channel, region, (paid_at AT TIME ZONE 'Asia/Shanghai')::date AS day, paid_fen
FROM raw.orders WHERE paid_at IS NOT NULL;

CREATE VIEW analytics.sales_events AS
SELECT order_id, channel, region, day, paid_fen AS amount_fen FROM analytics.paid_orders
UNION ALL
SELECT order_id, channel, region, (refunded_at AT TIME ZONE 'Asia/Shanghai')::date, -amount_fen
FROM raw.refunds JOIN analytics.paid_orders USING(order_id);

CREATE ROLE datapilot_reader LOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TEMPORARY, CREATE ON DATABASE %I FROM PUBLIC', current_database());
END $$;
GRANT USAGE ON SCHEMA analytics TO datapilot_reader;
GRANT SELECT ON analytics.sales_events, analytics.paid_orders TO datapilot_reader;
ALTER ROLE datapilot_reader SET search_path = pg_catalog, analytics;
ALTER ROLE datapilot_reader SET default_transaction_read_only = on;
ALTER ROLE datapilot_reader SET statement_timeout = '5s';
COMMIT;
